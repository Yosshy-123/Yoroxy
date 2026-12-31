/*
 * The Yoroxy patch for proxied pages, as a Scramjet plugin.
 *
 * Scramjet itself rewrites URLs, masks top/parent/frameElement inside the
 * proxy and follows meta refresh. What it does not do is route "open a new
 * tab / window" requests into this shell's tab bar. That is this file:
 *
 *   - link and form targets (_blank, named, _top, _parent) and modifier /
 *     middle clicks open shell tabs instead of real browser windows,
 *     a detached link's click() included, and a sandboxed frame's
 *     restrictions (top navigation, pop-ups, forms, downloads,
 *     modals) are enforced here from the tokens the plugin hands
 *     over, since the vendor table takes the sandbox attribute off;
 *   - a meta refresh in any frame is followed as a replace
 *     navigation of that frame;
 *   - window.open / window.close / history.back|forward|go of a tab's top
 *     document go through the shell bridge (__yoroxyShell);
 *   - a worker the page starts has its WebSockets relayed through
 *     this document over a transferred MessagePort, since the
 *     worker itself has no transport;
 *   - powerful-feature requests (camera, microphone, location, clipboard
 *     read, payment, notifications, devices, credentials, ...) ask the
 *     shell through the bridge and only reach the native API when the
 *     shell allows that request, apart from the low-risk requests the
 *     permission section allows for the document session, and a
 *     permission element (camera, microphone, geolocation, usermedia)
 *     never stands in the document to take the grant around it;
 *   - a click on a download-attribute link (blob: / data:, or same-origin
 *     http(s)) is fetched through the proxy and handed to the shell to
 *     save, because a browser download request bypasses the service
 *     worker that would route the proxied URL; external schemes need a
 *     trusted click (an
 *     unknown scheme also needs the shell's confirmation), and events
 *     the shell names for the user (a clipboard write, fullscreen, a
 *     download, a blocked opaque-origin navigation, a suppressed
 *     dialog, a fragment standing in plain text in the proxied URL)
 *     are reported to it through the bridge's notify method;
 *   - alert / confirm / prompt name the real site in the message and
 *     are suppressed while the document is hidden, and a
 *     background tab's document reads hidden with
 *     visibilitychange on each switch, as a browser tab's does;
 *   - shell shortcuts pressed inside the page (the Alt-based chords,
 *     the Ctrl page zoom, Alt interface zoom and find chords and
 *     F3 of ui/shortcuts.js, F5,
 *     an Escape the page did not claim, and the mouse back /
 *     forward buttons) are forwarded to the shell;
 *   - a document's window.name is the name the page gave its frame
 *     (the tab's claimed name at the top), never a frame's internal
 *     name;
 *   - window.opener, when the bridge supplies an opener handle, is
 *     the handle facade for the opener tab, in the same shape
 *     a window.open result stands in, and a window.open result is
 *     a handle facade whose opener is the opening document; a
 *     message from either tab names that same
 *     facade as its source, and an exact targetOrigin naming the
 *     document in the tab delivers in both directions;
 *   - a window a page can name (parent / top / a sibling or child
 *     frame / an opener / a message source) is the real window only
 *     when it is same-origin with the naming document and neither
 *     side is sandbox-opaque, a tab this document holds a handle
 *     facade for answering that facade instead; otherwise it is
 *     the wrapWindow facade
 *     below, whose document / storage / history getters throw and
 *     whose location setter is sandbox-gated. The vendor descriptor
 *     layer judges the same way, so descriptor routes answer the
 *     judged window too, never the shell.
 *
 * The plugin runs in the shell realm, but the patch itself must run in the
 * proxied page's realm: a function defined in the shell and handed to the
 * page would give the page the shell realm's Function constructor. So
 * yoroxyPagePatch below is written as a self-contained function, serialised
 * with toString(), rewritten like a page script (its location / parent
 * accesses stand judged) and evaluated in the page realm. `boot` carries
 * plain data, the shell bridge object (whose methods validate everything
 * they get) and a few host-realm
 * accessor functions for the accesses Scramjet rewrites in this source.
 * The patch captures them in closures and never returns a host-realm object
 * or function to the page: window.open results are facades built in the
 * page realm, location objects included.
 *
 *   Y.createScramjetPatchPlugin(getShell) -> ManagedPlugin
 *     getShell() returns the bridge object (bridge-proxy.js).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* Real origins the user has interacted with inside a
   * proxied document of this shell (a trusted pointerdown /
   * keydown the plugin sees in that document), for the
   * patch's autoplay gate: the browser's own autoplay
   * allowance is held by the proxy origin as a whole, so
   * operating the shell would otherwise let a first-visit
   * site autoplay with sound. Held in memory for the
   * shell's life, like the site mute; it names origins the
   * user visited, so it is never stored. It stands at this
   * scope, shared by every tab's plugin: a plugin is made
   * per pooled tab element, and a set held there made the
   * allowance follow the element - lost in a fresh tab on
   * the same site, inherited by an unrelated tab reusing
   * the element - not the shell. This file runs in the
   * controller host document, so a replaced host would start
   * it again: the shell hands it over with the cookie jar
   * (controller-host.js dumpState / seedState), and site-data
   * deletion forgets a host's origins with its cookies. */
  var interactedOrigins = new Set();
  Y.dumpInteractedOrigins = function () {
    return Array.from(interactedOrigins);
  };
  Y.seedInteractedOrigins = function (origins) {
    if (!Array.isArray(origins)) return;
    origins.forEach(function (origin) {
      /* Only a canonical http(s) origin stands, the one form
       * recordInteraction adds: anything else in a handed-over
       * state names no document this set could match, and
       * keeping it would only grow the set. The set itself
       * stays unbounded - every entry is an origin the user
       * actually interacted with, and evicting one would
       * silently take its autoplay allowance back. */
      try {
        var parsed = new URL(origin);
        if ((parsed.protocol === 'http:' ||
             parsed.protocol === 'https:') &&
            parsed.origin === origin) {
          interactedOrigins.add(origin);
        }
      } catch (err) { /* not an origin: not seeded */ }
    });
  };
  /* No host forgets every origin, as deleting every site's
   * data does. */
  Y.forgetInteractedOrigins = function (host) {
    Array.from(interactedOrigins).forEach(function (origin) {
      if (!host) {
        interactedOrigins.delete(origin);
        return;
      }
      try {
        if (new URL(origin).hostname === host) {
          interactedOrigins.delete(origin);
        }
      } catch (err) { /* an origin that does not parse stands */ }
    });
  };
  /* Every minted frame name itself, for a parent document
   * judging a name it is handed without the element - a
   * long task attribution's containerName, which names a
   * child frame the page left unnamed by its minted name. A
   * page-given name equal to a minted one reads empty
   * there; the names are eight random characters, so the
   * collision is the page naming a frame exactly a mint.
   * Held at this scope, as interactedOrigins above stands,
   * but bound to the element the name was minted on: the
   * map holds the element weakly, a name whose element is
   * gone is dropped as it is next judged, and a sweep past
   * the trigger below drops the dead in bulk, so a long
   * session's iframe churn cannot grow it without limit.
   * The trigger only starts a sweep; a live element's name
   * is never evicted, however many stand. Without WeakRef
   * the entry holds no element and stands, as a plain set
   * of names did. */
  /* A pending child's facade, by its real window, against
   * the initial document it was registered for: that
   * document's defaultView answers the facade, a later
   * document standing in the same window answers itself.
   * The first facade registered stands, so the identity
   * does not flip between naming documents. */
  var pendingFacades = new WeakMap(); // window -> { facade, doc }
  /* Document.prototype.defaultView, by prototype: the
   * native getter the first patch install in that realm
   * captured, and the judgement of the latest document
   * standing in it. */
  var defaultViewGetters = new WeakMap(); // proto -> { native, judge }
  var mintedNames = new Map(); // name -> WeakRef(element) | null
  var MINTED_NAME_SWEEP_AT = 1024;
  function recordMintedName(name, element) {
    mintedNames.set(name,
      typeof WeakRef === 'function' && element
        ? new WeakRef(element) : null);
    if (mintedNames.size > MINTED_NAME_SWEEP_AT) {
      mintedNames.forEach(function (ref, key) {
        if (ref && !ref.deref()) mintedNames.delete(key);
      });
    }
  }
  function isMintedName(name) {
    if (!mintedNames.has(name)) return false;
    var ref = mintedNames.get(name);
    if (ref && !ref.deref()) {
      mintedNames.delete(name);
      return false;
    }
    return true;
  }

  /*
   * Runs inside the proxied document. `boot` is
   *   { shell, framePrefix, appOrigin, tabTop, isTopLevel,
   *     ancestorOrigins, permissionFeatures, htmlRuleAttrs,
   *     sandboxRestrictions, delegationDeniedFeatures,
   *     aboutDocument, documentBaseUrl, documentReferrer,
   *     initialWindowName, mintedFrameName, isMintedFrameName,
   *     nativeSetAttribute, nativeGetAttribute,
   *     nativeRemoveAttribute, nativeGetAttributeNames,
   *     nativeSetNodeData, nativeGetNodeData, nativeAppendChild,
   *     getLocation,
   *     getParent, judgeWindow, registerWindowFacade,
   *     registerPendingFacade, claimDefaultViewGetter,
   *     defaultViewFor,
   *     registerFacadeOrigin, hasMessageSource, tabIdOfWindow,
   *     isSandboxOpaque, getFrames, realUrlOfWindow,
   *     framePrefixOfWindow,
   *     nativePostMessage, handlePostMessage,
   *     nativeAssign,
   *     nativeReplace, setHash, codecEncode,
   *     codecDecode, nativeCssSetProperty, nativeCssGetPropertyValue,
   *     nativeCssStyleValueParse, nativeCssUnparsedValue,
   *     workerTransportToken, workerWrapState, workerRelayState }
   * sandboxRestrictions is one token list per sandboxed ancestor frame
   * (the frame element's own sandbox attribute and each sandboxed
   * frame above it, up to the tab's top document), plus the lists
   * the tab itself inherited from a sandboxed opener: the vendor
   * table takes the sandbox attribute off the element, so the
   * restrictions it named are enforced here instead of natively.
   * aboutDocument says this document's address is an about: one
   * (about:blank, about:srcdoc): it stands on its embedder, so its
   * navigation is judged by its sandbox restrictions alone, and
   * documentBaseUrl is the nearest proxied ancestor's real address,
   * the base its relative references resolve against.
   * documentReferrer is this document's referrer as the plugin
   * judged it when the document started (the navigation's
   * $rfs source or the browser's own referrer decoded from
   * proxied form, under the $rfp policy the address carries,
   * by the service worker's Referer rules), which
   * document.referrer answers.
   * delegationDeniedFeatures names the features an ancestor frame's
   * allow list denies outright ('none') and the delegation features
   * a cross-origin embedding did not delegate to this document,
   * collected the same way, so a request for one is refused without
   * a shell prompt even in a browser with no permissions-policy
   * object to read. autoplayAllowed says audible autoplay stands
   * before interaction in this document (the user interacted with
   * this real origin earlier in the shell, or every cross-origin
   * embedding delegated autoplay).
   * initialWindowName is the nested frame's page-visible
   * window.name as its document starts (the name the page gave
   * the frame, or one an earlier document of the frame set;
   * '' when the frame's name is the controller's minted
   * internal name, which mintedFrameName then carries for the
   * native write-back, or null when there is none).
   * isMintedFrameName(name) answers whether a name is a minted
   * internal name of any frame, for a parent document handed a
   * child frame's name without its element.
   * ancestorOrigins is the real origin of each ancestor document
   * up to the tab's top document ('null' for a sandboxed-opaque
   * ancestor), the list location.ancestorOrigins answers; the
   * shell above the tab is not in it, as a top-level document's
   * list is empty in a browser tab.
   * appOrigin is this app's own origin, where the browser holds
   * the blobs a document creates: an about: document's judged
   * location origin is 'null', so a blob address the patch hands
   * to an element or the browser there names appOrigin instead.
   * codecEncode / codecDecode are the proxied-URL codec
   * (common/url-codec.js), handed over like the other host functions.
   * permissionFeatures is the shell's permission feature list
   * (common/config.js PERMISSION_FEATURES) as plain data.
   * htmlRuleAttrs is the vendor attribute table's attribute
   * names ($scramjet.htmlRules in scramjet.js, the table the
   * HTML rewriter itself reads), as plain data: the paste and
   * insertHTML gate below judges the same names the rewriter
   * rewrites, from that one table, instead of a second list
   * here that can fall behind it. It is null where the table
   * cannot be read, and the gate then judges every attribute
   * name rather than none.
   * shell may be null (no shell: everything navigates the current frame and
   * a real browser window is never opened). This function must not reference
   * anything from the shell realm: it is serialised and evaluated in the page.
   * Installing once per document is the plugin's job (a WeakSet there).
   */
  function yoroxyPagePatch(boot) {
    'use strict';
    var o = window;
    if (!o.document) return;
    /* Intrinsics captured as the patch installs, before page
     * scripts run: a judgement, gate, rewrite or state key below
     * never reads a constructor, static or prototype method the
     * page can replace afterwards (a replaced Array filter
     * answering every feature granted, a replaced URL naming
     * every origin its own, a replaced Function apply widening
     * a native call past the allowed part). Display and error
     * text stand outside this: they judge nothing. Nothing is
     * frozen - the page's own replacements stand for its own
     * code; only this patch's calls go through the captures. */
    var reflectApply = o.Reflect.apply;
    var reflectConstruct = o.Reflect.construct;
    function applyFn(fn, thisArg, args) {
      return reflectApply(fn, thisArg,
        args === null || args === undefined ? [] : args);
    }
    function callFn(fn, thisArg) {
      var args = [];
      for (var i = 2; i < arguments.length; i++) {
        args[args.length] = arguments[i];
      }
      return reflectApply(fn, thisArg, args);
    }
    var NativeURL = o.URL;
    var nativeCreateObjectURL = NativeURL.createObjectURL;
    var nativeRevokeObjectURL = NativeURL.revokeObjectURL;
    var NativeURLSearchParams = o.URLSearchParams;
    var NativeProxy = o.Proxy;
    var NativeWeakMap = o.WeakMap;
    var NativeWeakSet = o.WeakSet;
    var NativeMap = o.Map;
    var NativeSet = o.Set;
    var NativeError = o.Error;
    var NativeTypeError = o.TypeError;
    var NativeDOMException = o.DOMException;
    var NativeEventTarget = o.EventTarget;
    var NativeRegExp = o.RegExp;
    var NativeString = o.String;
    var NativeNumber = o.Number;
    var NativeBoolean = o.Boolean;
    var NativeSymbol = o.Symbol;
    var NativeFormData = o.FormData;
    var NativeBlob = o.Blob;
    var NativeTextEncoder = o.TextEncoder;
    var NativeTextDecoder = o.TextDecoder;
    var NativeUint8Array = o.Uint8Array;
    var NativeMutationObserver = o.MutationObserver;
    var NativeRequest = o.Request;
    var NativeDataView = o.DataView;
    var NativeDate = o.Date;
    var NativeFileReader = o.FileReader;
    var SegmenterCtor = o.Intl && o.Intl.Segmenter;
    var NativeCSSStyleSheet = o.CSSStyleSheet;
    var NativeCSSVariableReferenceValue = o.CSSVariableReferenceValue;
    var NativeCSSUnparsedValue = o.CSSUnparsedValue;
    var NativeCSSStyleValue = o.CSSStyleValue;
    var NativeMouseEvent = o.MouseEvent;
    var NativeSpeechRecognitionErrorEvent =
      o.SpeechRecognitionErrorEvent;
    var NativeSpeechSynthesisErrorEvent =
      o.SpeechSynthesisErrorEvent;
    var NativePasswordCredential = o.PasswordCredential;
    var NativeFederatedCredential = o.FederatedCredential;
    /* Constructors a brand check below names, captured the same
     * way: a page replacing window.Navigator (or its kin) must
     * not answer for the receiver a gated method was called
     * on. */
    var NativeMediaStreamTrack = o.MediaStreamTrack;
    var NativeNavigatorCtor = o.Navigator;
    var NativeGeolocation = o.Geolocation;
    var NativeClipboard = o.Clipboard;
    var NativeCredentialsContainer = o.CredentialsContainer;
    var NativeElement = o.Element;
    var NativeScreenOrientation = o.ScreenOrientation;
    var NativeFileSystemHandle = o.FileSystemHandle;
    var NativeSpeechGrammarList = o.SpeechGrammarList;
    var NativePermissions = o.Permissions;
    var NativeHTMLMediaElement = o.HTMLMediaElement;
    var NativeDocument = o.Document;
    var NativeSVGElement = o.SVGElement;
    var NativeArrayBuffer = o.ArrayBuffer;
    var nativeNavigator = o.navigator;
    /* This document's own history object, captured before the
     * patch's history accessor stands: the traversal and
     * pushState judgements compare a receiver against it, and
     * a live o.history read answers whatever descriptor the
     * page left standing there. */
    var nativeOwnHistory = null;
    try { nativeOwnHistory = o.history; } catch (err) { /* none */ }
    var arrayIsArray = o.Array.isArray;
    var arrayFrom = o.Array.from;
    var arraySlice = o.Array.prototype.slice;
    var arrayIndexOf = o.Array.prototype.indexOf;
    var hasOwnPropertyFn = o.Object.prototype.hasOwnProperty;
    var nativeObjectPrototype = o.Object.prototype;
    var objectCreate = o.Object.create;
    var objectDefineProperty = o.Object.defineProperty;
    var objectDefineProperties = o.Object.defineProperties;
    var objectGetOwnPropertyDescriptor =
      o.Object.getOwnPropertyDescriptor;
    var objectKeys = o.Object.keys;
    var objectGetPrototypeOf = o.Object.getPrototypeOf;
    var objectSetPrototypeOf = o.Object.setPrototypeOf;
    var objectGetOwnPropertyNames = o.Object.getOwnPropertyNames;
    var objectGetOwnPropertySymbols = o.Object.getOwnPropertySymbols;
    var jsonStringify = o.JSON.stringify;
    var jsonParse = o.JSON.parse;
    var reflectDefineProperty = o.Reflect.defineProperty;
    /* A computed delete in this source stands rewritten
     * through the vendor wrap-property names, so deleting
     * a facade target's eval by name would delete its
     * rewritten name again and leave the claim standing:
     * the facade's deletes go through the captured
     * Reflect.deleteProperty, naming the property itself. */
    var reflectDeleteProperty = o.Reflect.deleteProperty;
    var reflectOwnKeys = o.Reflect.ownKeys;
    var reflectGet = o.Reflect.get;
    var reflectSet = o.Reflect.set;
    var reflectGetOwnPropertyDescriptor =
      o.Reflect.getOwnPropertyDescriptor;
    var mathImul = o.Math.imul;
    var mathFloor = o.Math.floor;
    var mathRandom = o.Math.random;
    var mathMin = o.Math.min;
    var mathMax = o.Math.max;
    var mathRound = o.Math.round;
    var mathTrunc = o.Math.trunc;
    var dateNow = o.Date.now;
    var stringFromCharCode = o.String.fromCharCode;
    var stringFromCodePoint = o.String.fromCodePoint;
    var symbolIterator = o.Symbol.iterator;
    var symbolToStringTag = o.Symbol.toStringTag;
    var symbolHasInstance = o.Symbol.hasInstance;
    var nativeHasInstance = o.Function.prototype[symbolHasInstance];
    function isInstanceOf(value, ctor) {
      try {
        return !!ctor && !!nativeHasInstance &&
          callFn(nativeHasInstance, ctor, value);
      } catch (err) { return false; }
    }
    var arrayForEachFn = o.Array.prototype.forEach;
    var arrayMapFn = o.Array.prototype.map;
    var arrayFilterFn = o.Array.prototype.filter;
    var arraySomeFn = o.Array.prototype.some;
    var arrayEveryFn = o.Array.prototype.every;
    var arrayPopFn = o.Array.prototype.pop;
    var arraySpliceFn = o.Array.prototype.splice;
    var arrayConcatFn = o.Array.prototype.concat;
    var arrayJoinFn = o.Array.prototype.join;
    var arraySortFn = o.Array.prototype.sort;
    var mapForEachFn = o.Map.prototype.forEach;
    var setForEachFn = o.Set.prototype.forEach;
    var formDataForEachFn = NativeFormData &&
      NativeFormData.prototype.forEach;
    function listForEach(list, callback) {
      if (isInstanceOf(list, NativeMap)) {
        return callFn(mapForEachFn, list, callback);
      }
      if (isInstanceOf(list, NativeSet)) {
        return callFn(setForEachFn, list, callback);
      }
      if (formDataForEachFn && isInstanceOf(list, NativeFormData)) {
        return callFn(formDataForEachFn, list, callback);
      }
      return callFn(arrayForEachFn, list, callback);
    }
    function listMap(list, callback) {
      return callFn(arrayMapFn, list, callback);
    }
    function listFilter(list, callback) {
      return callFn(arrayFilterFn, list, callback);
    }
    function listSome(list, callback) {
      return callFn(arraySomeFn, list, callback);
    }
    function listEvery(list, callback) {
      return callFn(arrayEveryFn, list, callback);
    }
    function pushItem(list) {
      for (var i = 1; i < arguments.length; i++) {
        list[list.length] = arguments[i];
      }
      return list.length;
    }
    function listPop(list) { return callFn(arrayPopFn, list); }
    function listSplice(list, start, count) {
      return callFn(arraySpliceFn, list, start, count);
    }
    function listConcat(list) {
      var args = [];
      for (var i = 1; i < arguments.length; i++) {
        args[args.length] = arguments[i];
      }
      return applyFn(arrayConcatFn, list, args);
    }
    function listJoin(list, separator) {
      return callFn(arrayJoinFn, list, separator);
    }
    function listSort(list, compare) {
      return callFn(arraySortFn, list, compare);
    }
    function listIndexOf(list, value) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] === value) return i;
      }
      return -1;
    }
    var stringIndexOfFn = o.String.prototype.indexOf;
    var stringSliceFn = o.String.prototype.slice;
    var stringToLowerCaseFn = o.String.prototype.toLowerCase;
    var stringToUpperCaseFn = o.String.prototype.toUpperCase;
    var stringTrimFn = o.String.prototype.trim;
    var stringReplaceFn = o.String.prototype.replace;
    var stringSplitFn = o.String.prototype.split;
    var stringCharCodeAtFn = o.String.prototype.charCodeAt;
    var stringCharAtFn = o.String.prototype.charAt;
    var stringStartsWithFn = o.String.prototype.startsWith;
    var stringEndsWithFn = o.String.prototype.endsWith;
    var stringRepeatFn = o.String.prototype.repeat;
    var stringCodePointAtFn = o.String.prototype.codePointAt;
    function stringIndexOf(text, search, from) {
      return callFn(stringIndexOfFn, text, search, from);
    }
    function indexOfOf(value, search, from) {
      return typeof value === 'string'
        ? stringIndexOf(value, search, from)
        : listIndexOf(value, search);
    }
    var typedArraySliceFn =
      objectGetPrototypeOf(o.Uint8Array).prototype.slice;
    var arrayBufferSliceFn = o.ArrayBuffer.prototype.slice;
    var arrayBufferIsView = o.ArrayBuffer.isView;
    function sliceOf(value, start, end) {
      if (typeof value === 'string') {
        return callFn(stringSliceFn, value, start, end);
      }
      if (arrayBufferIsView(value)) {
        return callFn(typedArraySliceFn, value, start, end);
      }
      if (isInstanceOf(value, NativeArrayBuffer)) {
        return callFn(arrayBufferSliceFn, value, start, end);
      }
      return callFn(arraySlice, value, start, end);
    }
    function stringToLowerCase(text) {
      return callFn(stringToLowerCaseFn, text);
    }
    function stringToUpperCase(text) {
      return callFn(stringToUpperCaseFn, text);
    }
    function stringTrim(text) { return callFn(stringTrimFn, text); }
    function stringReplace(text, search, replacement) {
      return callFn(stringReplaceFn, text, search, replacement);
    }
    function stringSplit(text, separator, limit) {
      return callFn(stringSplitFn, text, separator, limit);
    }
    function stringCharCodeAt(text, index) {
      return callFn(stringCharCodeAtFn, text, index);
    }
    function stringCharAt(text, index) {
      return callFn(stringCharAtFn, text, index);
    }
    function stringStartsWith(text, search, from) {
      return callFn(stringStartsWithFn, text, search, from);
    }
    function stringEndsWith(text, search, end) {
      return callFn(stringEndsWithFn, text, search, end);
    }
    function stringRepeat(text, count) {
      return callFn(stringRepeatFn, text, count);
    }
    function stringCodePointAt(text, index) {
      return callFn(stringCodePointAtFn, text, index);
    }
    var regexpTestFn = o.RegExp.prototype.test;
    var regexpExecFn = o.RegExp.prototype.exec;
    function regexpTest(regexp, text) {
      return callFn(regexpTestFn, regexp, text);
    }
    function regexpExec(regexp, text) {
      return callFn(regexpExecFn, regexp, text);
    }
    var numberToStringFn = o.Number.prototype.toString;
    function numberToString(value, radix) {
      return callFn(numberToStringFn, value, radix);
    }
    var urlSearchParamsToStringFn =
      NativeURLSearchParams.prototype.toString;
    function urlSearchParamsToString(params) {
      return callFn(urlSearchParamsToStringFn, params);
    }
    /* This document's origin and activation/policy objects as
     * they stand at install: none of them changes for a
     * document, and a live read would answer whatever the page
     * later defines over them. */
    var documentOrigin = null;
    try { documentOrigin = o.origin; } catch (err) { /* opaque */ }
    var nativeUserActivation = nativeNavigator &&
      nativeNavigator.userActivation;
    var userActivationIsActive = null;
    try {
      var uaDesc = o.UserActivation &&
        objectGetOwnPropertyDescriptor(
          o.UserActivation.prototype, 'isActive');
      userActivationIsActive = uaDesc && uaDesc.get;
    } catch (err) { /* no activation object */ }
    function userActivationActive() {
      if (!nativeUserActivation) return null;
      try {
        return !!(userActivationIsActive
          ? callFn(userActivationIsActive, nativeUserActivation)
          : nativeUserActivation.isActive);
      } catch (err) { return false; }
    }
    var nativePermissionsPolicy = null;
    var policyAllowsFeature = null;
    var policyFeaturesFn = null;
    try {
      nativePermissionsPolicy = o.document.permissionsPolicy ||
        o.document.featurePolicy || null;
      if (nativePermissionsPolicy) {
        policyAllowsFeature =
          nativePermissionsPolicy.allowsFeature;
        policyFeaturesFn = nativePermissionsPolicy.features;
      }
    } catch (err) { /* no policy object */ }
    var nativeSendBeacon = nativeNavigator &&
      nativeNavigator.sendBeacon;
    /* State containers the patch itself holds (facade and
     * handle registries, pending plans, snapshot memos): their
     * prototype methods are captured the same way, or a replaced
     * Map.prototype.get answers for the registry. */
    var mapGetFn = o.Map.prototype.get;
    var mapSetFn = o.Map.prototype.set;
    var mapHasFn = o.Map.prototype.has;
    var mapDeleteFn = o.Map.prototype.delete;
    var weakMapGetFn = o.WeakMap.prototype.get;
    var weakMapSetFn = o.WeakMap.prototype.set;
    var weakMapHasFn = o.WeakMap.prototype.has;
    var weakMapDeleteFn = o.WeakMap.prototype.delete;
    var setAddFn = o.Set.prototype.add;
    var setHasFn = o.Set.prototype.has;
    var setDeleteFn = o.Set.prototype.delete;
    var weakSetAddFn = o.WeakSet.prototype.add;
    var weakSetHasFn = o.WeakSet.prototype.has;
    var weakSetDeleteFn = o.WeakSet.prototype.delete;
    var typedArraySetFn =
      objectGetPrototypeOf(o.Uint8Array).prototype.set;
    var NativeHeaders = o.Headers;
    var headersGetFn = NativeHeaders && NativeHeaders.prototype.get;
    var urlSearchParamsAppendFn =
      NativeURLSearchParams.prototype.append;
    /* The container's kind is judged by its toString tag, not
     * instanceof: a container another realm made - the worker
     * relay registry the plugin holds in the host realm and
     * hands over in boot, a fetch response's Headers in an
     * about: document - fails this realm's instanceof, and
     * the Map method it then fell through to throws on the
     * incompatible receiver. The tag names the kind across
     * realms, and the captured prototype method still
     * brand-checks the receiver it is called on. */
    var objectToStringFn = o.Object.prototype.toString;
    function stateTag(state) {
      return callFn(objectToStringFn, state);
    }
    function stateGet(state, key) {
      var tag = stateTag(state);
      if (tag === '[object WeakMap]') {
        return callFn(weakMapGetFn, state, key);
      }
      if (headersGetFn && tag === '[object Headers]') {
        return callFn(headersGetFn, state, key);
      }
      return callFn(mapGetFn, state, key);
    }
    function stateSet(state, key, value) {
      if (arrayBufferIsView(state)) {
        return callFn(typedArraySetFn, state, key, value);
      }
      if (stateTag(state) === '[object WeakMap]') {
        return callFn(weakMapSetFn, state, key, value);
      }
      return callFn(mapSetFn, state, key, value);
    }
    function stateHas(state, key) {
      var tag = stateTag(state);
      if (tag === '[object WeakMap]') {
        return callFn(weakMapHasFn, state, key);
      }
      if (tag === '[object WeakSet]') {
        return callFn(weakSetHasFn, state, key);
      }
      if (tag === '[object Set]') {
        return callFn(setHasFn, state, key);
      }
      return callFn(mapHasFn, state, key);
    }
    function stateAdd(state, value) {
      if (stateTag(state) === '[object WeakSet]') {
        return callFn(weakSetAddFn, state, value);
      }
      return callFn(setAddFn, state, value);
    }
    function stateDelete(state, key) {
      var tag = stateTag(state);
      if (tag === '[object WeakMap]') {
        return callFn(weakMapDeleteFn, state, key);
      }
      if (tag === '[object WeakSet]') {
        return callFn(weakSetDeleteFn, state, key);
      }
      if (tag === '[object Set]') {
        return callFn(setDeleteFn, state, key);
      }
      return callFn(mapDeleteFn, state, key);
    }
    function paramsAppend(params, name, value) {
      return callFn(urlSearchParamsAppendFn, params, name, value);
    }

    /* Claim the document before installing anything: if the patch
     * throws part-way, the plugin must not run it again on this
     * document and double-register its wrappers and listeners over
     * the part that installed. A failure before this point (the
     * eval never entered) leaves the document unclaimed and the
     * retry the plugin intends still possible. */
    if (boot.markInstalled) boot.markInstalled();

    /* The document this install stands for. Touching a frame
     * before its document commits installs the patch in the
     * initial about:blank document too, and that install's
     * window listeners survive the navigation into the committed
     * document, whose own install then stands beside them. The
     * stale install's boot describes the blank document and its
     * embedder, not the page now standing, so its link and form
     * listeners stand down once the window's document is no
     * longer theirs; without that, both installs plan one
     * submission and a POST into a new tab is prepared twice,
     * the second re-point encoding the first's proxied action
     * again. */
    var patchDocument = o.document;

    var shell = boot.shell || null;
    /* Gated APIs whose install failed in this document (see
     * install below): counted from the first install call,
     * which stands before install's own definition line. */
    var installFailures = 0;
    var framePrefix = boot.framePrefix || '';
    var appOrigin = boot.appOrigin || null;
    var tabTop = boot.tabTop || o;
    /* The cookie context the plugin judged for this document: the
     * origin a navigation this document starts is initiated by,
     * the tab top document's origin, and whether this document
     * stands in a third-party context (embedded cross-site, or
     * nested under a cross-site frame), where a browser carries
     * SameSite=None with Secure only. */
    var cookieInitiatorOrigin = boot.initiatorOrigin || null;
    var cookieTopOrigin = boot.topOrigin || null;
    var cookieThirdParty = !!boot.cookieThirdParty;
    var nativeSetAttr = boot.nativeSetAttribute
      ? function (el, name, value) { return callHost(boot.nativeSetAttribute, null, [el, name, value]); }
      : null;
    var nativeGetAttr = boot.nativeGetAttribute
      ? function (el, name) { return callHost(boot.nativeGetAttribute, null, [el, name]); }
      : null;
    var nativeRemoveAttr = boot.nativeRemoveAttribute
      ? function (el, name) { return callHost(boot.nativeRemoveAttribute, null, [el, name]); }
      : null;
    var nativeAttrNames = boot.nativeGetAttributeNames
      ? function (el) { return callHost(boot.nativeGetAttributeNames, null, [el]); }
      : null;
    var nativeSetNodeData = boot.nativeSetNodeData
      ? function (node, text) {
          return callHost(boot.nativeSetNodeData, null, [node, text]);
        }
      : null;
    var nativeGetNodeData = boot.nativeGetNodeData
      ? function (node) {
          return callHost(boot.nativeGetNodeData, null, [node]);
        }
      : null;
    var nativeAppendChild = boot.nativeAppendChild
      ? function (parent, child) {
          return callHost(boot.nativeAppendChild, null,
            [parent, child]);
        }
      : null;
    /* The native descriptor read: the page realm's
     * Object.getOwnPropertyDescriptor answers a guarded window
     * key through the vendor descriptor layer, which reads the
     * property itself - the parent/frames getters below would
     * recurse through it without bound. */
    var nativeDescriptor = boot.nativeGetOwnPropertyDescriptor
      ? function (obj, key) {
          return callHost(boot.nativeGetOwnPropertyDescriptor,
            null, [obj, key]);
        }
      : null;
    // Scramjet rewrites .location / .parent accesses in this source too
    // (computed ones included), so the real accesses arrive via boot.
    var getLocation = function (obj) { return callHost(boot.getLocation, null, [obj]); };
    var getParent = function (obj) { return callHost(boot.getParent, null, [obj]); };
    /* The vendor window judge (scramjet.js module 3680): the real
     * window when this document may reach it, the wrapWindow facade
     * registered below when it may not. */
    var judgeWindow = boot.judgeWindow
      ? function (w) { return callHost(boot.judgeWindow, null, [w]); }
      : function (w) { return w; };
    /* A facade's recipient real origin, for the vendor
     * postMessage judge's targetOrigin judgement: registered in
     * the shared box's WeakMap through boot, never standing as
     * a property a page can read off the facade - a cross-origin
     * window's current origin is exactly what the facade keeps
     * from the page holding it. */
    function registerFacadeOrigin(facade, readOrigin) {
      if (!boot.registerFacadeOrigin) return;
      try {
        callHost(boot.registerFacadeOrigin, null,
          [facade, readOrigin]);
      } catch (err) { /* an exact targetOrigin fails closed */ }
    }
    /* Whether a message stands as the vendor's envelope: its
     * shape alone proves nothing - a page can hand the shape
     * itself to a facade, naming any origin it likes - so the
     * envelope stands only where its one-time source token is
     * registered in the shared box, asked through boot. A
     * shape with no registered token is the page's data, and
     * is enveloped and judged like any other message. */
    function isRegisteredEnvelope(message) {
      if (!message || typeof message !== 'object' ||
          message.$scramjet$messagetype !== 'window' ||
          typeof message.$scramjet$source !== 'string' ||
          !boot.hasMessageSource) {
        return false;
      }
      try {
        return !!callHost(boot.hasMessageSource, null,
          [message.$scramjet$source]);
      } catch (err) {
        return false;
      }
    }
    /* The shell tab a tab-frame window stands in now, or null
     * when it stands in none (a pooled frame between tabs): a
     * handle facade registered for a window is that tab's only
     * while the window still stands in it, or in no tab yet. */
    var tabIdOfWindow = boot.tabIdOfWindow
      ? function (w) { return callHost(boot.tabIdOfWindow, null, [w]); }
      : function () { return null; };
    /* The real child-frame list of a window: this window's own
     * frames property answers the facade (below), so internal
     * walks read the native list through boot. */
    var getFrames = boot.getFrames
      ? function (w) { return callHost(boot.getFrames, null, [w]); }
      : function (w) { return w.frames; };
    /* The real address of a window in any tab, decoded host
     * side: this document's own decoding reads only its tab's
     * frame prefix, so a frame of another tab stands
     * undecodable here and would read as about:blank - and
     * with it as readable - whatever origin it stands on.
     * Null where no proxied web document stands (a blank, a
     * srcdoc or an internal document). */
    var hostRealUrlOf = boot.realUrlOfWindow
      ? function (w) { return callHost(boot.realUrlOfWindow, null, [w]); }
      : null;
    /* The frame prefix of the tab a window stands in, read
     * host side from its own or an ancestor's proxied path: a
     * navigation into a frame of another tab loads under that
     * tab's prefix, as a form target's submission does, never
     * under this document's. */
    var hostFramePrefixOf = boot.framePrefixOfWindow
      ? function (w) {
          return callHost(boot.framePrefixOfWindow, null, [w]);
        }
      : null;
    /* A native postMessage call: a member call in this source is
     * rewritten through the vendor wrappostmessage, which would
     * envelope an already-enveloped message a second time. */
    var nativePostMessage = boot.nativePostMessage
      ? function (w, message, target, transfer) {
          return callHost(boot.nativePostMessage, null,
            [w, message, target, transfer]);
        }
      : function (w, message, target, transfer) {
          return w.postMessage(message, target, transfer);
        };
    /* A shell handle's postMessage, called from the host side:
     * a member access in this source is rewritten through the
     * vendor wrappostmessage, which would envelope an
     * already-enveloped message a second time. */
    var handlePostMessage = boot.handlePostMessage
      ? function (handle, message, target, transfer) {
          return callHost(boot.handlePostMessage, null,
            [handle, message, target, transfer]);
        }
      : function (handle, message, target, transfer) {
          return handle.postMessage(message, target, transfer);
        };
    var nativeAssign = boot.nativeAssign
      ? function (w, url) { return callHost(boot.nativeAssign, null, [w, url]); }
      : null;
    var nativeReplace = boot.nativeReplace
      ? function (w, url) { return callHost(boot.nativeReplace, null, [w, url]); }
      : null;
    var registerTabVisibility = boot.registerTabVisibility
      ? function (listener) {
          return callHost(boot.registerTabVisibility, null, [listener]);
        }
      : null;
    var tabVisibleNow = boot.tabVisibleNow
      ? function () { return callHost(boot.tabVisibleNow, null, []); }
      : null;
    var codecEncode = function (url) { return callHost(boot.codecEncode, null, [url]); };
    var codecDecode = function (encoded) { return callHost(boot.codecDecode, null, [encoded]); };
    /* The scramjet-attr-* stash form, mirroring the vendor patch in
     * scramjet.js: '~x:' plus the value's UTF-8 bytes XORed with the
     * same xorshift32 keystream the URL codec uses, seeded from the
     * length and a random nonce, as unpadded base64url. Every stash
     * value is stored this way - a relative value and a script's
     * source included - so no plain base64 decode of a stash reads
     * back the original. Obfuscation, not encryption, as the codec. */
    var STASH_ALPHABET =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    function stashKeystream(bytes, nonce) {
      var state = (0x9e3779b9 ^ mathImul(bytes.length, 0x85ebca6b)) >>> 0;
      for (var i = 0; i < 5; i++) {
        state = mathImul(state ^ nonce[i], 0x01000193) >>> 0;
      }
      if (!state) state = 0x9e3779b9;
      for (var j = 0; j < bytes.length; j++) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        bytes[j] ^= (state >>> 16) & 0xff;
      }
    }
    var stashEncoder = new NativeTextEncoder();
    var stashNoncePool = null;
    var stashNonceAt = 0;
    function stashEncode(value) {
      var bytes = stashEncoder.encode(NativeString(value));
      var nonce = new NativeUint8Array(5);
      try {
        /* Five fresh random bytes per stash, consumed from a
         * refilled pool: a getRandomValues call per attribute
         * dominated bulk DOM writes. */
        if (!stashNoncePool || stashNonceAt + 5 > stashNoncePool.length) {
          stashNoncePool = new NativeUint8Array(5100);
          callFn(nativeGetRandomValues, nativeCrypto, stashNoncePool);
          stashNonceAt = 0;
        }
        stateSet(nonce, stashNoncePool.subarray(stashNonceAt, stashNonceAt + 5));
        stashNonceAt += 5;
      } catch (err) {
        stashNoncePool = null;
        for (var i = 0; i < 5; i++) {
          nonce[i] = mathFloor(mathRandom() * 256);
        }
      }
      stashKeystream(bytes, nonce);
      var all = new NativeUint8Array(5 + bytes.length);
      stateSet(all, nonce);
      stateSet(all, bytes, 5);
      var out = '~x:';
      for (var k = 0; k < all.length; k += 3) {
        var a = all[k];
        var b = k + 1 < all.length ? all[k + 1] : 0;
        var c = k + 2 < all.length ? all[k + 2] : 0;
        out += STASH_ALPHABET[a >> 2] +
          STASH_ALPHABET[((a & 3) << 4) | (b >> 4)];
        if (k + 1 < all.length) {
          out += STASH_ALPHABET[((b & 15) << 2) | (c >> 6)];
        }
        if (k + 2 < all.length) out += STASH_ALPHABET[c & 63];
      }
      return out;
    }
    function stashDecode(value) {
      if (typeof value !== 'string' || indexOfOf(value, '~x:') !== 0) {
        return value;
      }
      try {
        var text = sliceOf(value, 3);
        if (text.length % 4 === 1) return value;
        var bytes = new NativeUint8Array((text.length * 6) >> 3);
        var used = 0;
        var acc = 0;
        var bits = 0;
        for (var i = 0; i < text.length; i++) {
          var v = indexOfOf(STASH_ALPHABET, text[i]);
          if (v < 0) return value;
          acc = (acc << 6) | v;
          bits += 6;
          if (bits >= 8) {
            bits -= 8;
            bytes[used++] = (acc >> bits) & 0xff;
          }
        }
        if (used < 5 || (bits && (acc & ((1 << bits) - 1)) !== 0)) {
          return value;
        }
        var payload = sliceOf(bytes, 5, used);
        stashKeystream(payload, sliceOf(bytes, 0, 5));
        return new NativeTextDecoder('utf-8',
          { fatal: true, ignoreBOM: true }).decode(payload);
      } catch (err) {
        return value;
      }
    }
    /* Setting the real location's hash directly bypasses Scramjet's
     * rewriting, so the value written must already be in proxied form:
     * '#' plus the fragment through the codec, as Scramjet writes it.
     * Callers pass the real fragment, with or without its '#'. */
    var bootSetHash = boot.setHash
      ? function (w, hash) {
          var u = new NativeURL('http://hash.invalid/');
          u.hash = hash;
          var encoded = u.hash ? '#' + codecEncode(sliceOf(u.hash, 1)) : '';
          return callHost(boot.setHash, null, [w, encoded]);
        }
      : null;
    var nativeSetTimeout = o.setTimeout;
    var nativeClearTimeout = o.clearTimeout;
    /* Globals an internal judgement or load names, captured
     * before page scripts run: the vendor fetch the patch's
     * own loads go through (a page replacing window.fetch
     * must not be handed the real address an internal load
     * names, nor answer for it), the vendor postMessage
     * wrapper a facade delivery is enveloped through (a
     * replacement would be handed the real recipient
     * window), atob for a data: download, and the plain
     * conversions a CSS escape, a refresh delay, a filename
     * and a fragment are judged by. The about: document
     * fetch wrapper below stands in capturedFetch's place
     * once it installs, so an internal blob: load in such a
     * document still reaches the form the browser holds. */
    var capturedFetch = o.fetch;
    function internalFetch(url, init) {
      return callFn(capturedFetch, o, url, init);
    }
    var nativeWrapPostMessage = o.$scramjet$wrappostmessage;
    var nativeAtob = o.atob;
    var nativeParseInt = o.parseInt;
    var nativeParseFloat = o.parseFloat;
    var nativeIsFinite = o.isFinite;
    var nativeDecodeURIComponent = o.decodeURIComponent;
    var nativeCrypto = o.crypto;
    var nativeGetRandomValues = nativeCrypto &&
      nativeCrypto.getRandomValues;
    /* The native Promise and its statics / then, captured before
     * page scripts run. A decision this patch makes - a shell
     * permission answer above all - is never carried by a
     * promise the page can replace: confirmPermission and its
     * kin deliver by callback (below), and every promise this
     * patch hands the page is a native one, as a native API
     * answers whatever window.Promise the page installed. The
     * price is identity: a page that replaced window.Promise
     * with a subclass sees native promises from the gated
     * APIs, not its subclass, and a then it replaced on
     * Promise.prototype is not the then internal chains run. */
    var NativePromise = o.Promise;
    var nativePromiseResolve = NativePromise.resolve;
    var nativePromiseReject = NativePromise.reject;
    var nativePromiseAll = NativePromise.all;
    var nativePromiseThen = NativePromise.prototype.then;
    function promiseResolve(value) {
      return callFn(nativePromiseResolve, NativePromise, value);
    }
    function promiseReject(err) {
      return callFn(nativePromiseReject, NativePromise, err);
    }
    function promiseAll(values) {
      return callFn(nativePromiseAll, NativePromise, values);
    }
    function promiseThen(promise, onFulfilled, onRejected) {
      return callFn(nativePromiseThen, promise, onFulfilled, onRejected);
    }
    var nativeQueueMicrotask = o.queueMicrotask;
    var nativeDispatchEvent = o.EventTarget.prototype.dispatchEvent;
    var NativeCustomEvent = o.CustomEvent;
    /* Native shape getters and methods for the judgements
     * below: an own localName / nodeType / namespaceURI /
     * isConnected a page defines, or a remove / querySelectorAll
     * it replaces, must not answer for the element a scan is
     * judging (a permission element, a link, a named frame). */
    function nativeGetter(proto, key) {
      var desc = proto && objectGetOwnPropertyDescriptor(proto, key);
      return desc && typeof desc.get === 'function' ? desc.get : null;
    }
    /* The hooked getters answer only for the vendor's wrapped
     * node; a template parse stands real, and judging it
     * through them throws. The boot descriptor read answers
     * for both forms, so a shape getter stands on it where
     * it stands at all. */
    function shapeGetter(path, proto, key) {
      var captured = nativeGetter(proto, key);
      if (!boot.nativeDescriptorGet) return captured;
      return function (node) {
        var target = node === undefined ? this : node;
        return callHost(boot.nativeDescriptorGet, null,
          [path, target]);
      };
    }
    var nativeNodeType = shapeGetter(
      'Node.prototype.nodeType', o.Node.prototype, 'nodeType');
    var nativeLocalName = shapeGetter(
      'Element.prototype.localName', o.Element.prototype, 'localName');
    var nativeNamespaceURI = shapeGetter(
      'Element.prototype.namespaceURI', o.Element.prototype,
      'namespaceURI');
    var nativeIsConnected = shapeGetter(
      'Node.prototype.isConnected', o.Node.prototype, 'isConnected');
    var nativeParentNode = shapeGetter(
      'Node.prototype.parentNode', o.Node.prototype, 'parentNode');
    function nodeTypeOf(node) {
      try { return callFn(nativeNodeType, node); }
      catch (err) { return undefined; }
    }
    function localNameOf(node) {
      try { return callFn(nativeLocalName, node); }
      catch (err) { return undefined; }
    }
    function namespaceOf(node) {
      try { return callFn(nativeNamespaceURI, node); }
      catch (err) { return undefined; }
    }
    function isConnectedOf(node) {
      try { return !!callFn(nativeIsConnected, node); }
      catch (err) { return false; }
    }
    var nativeRemove = o.Element.prototype.remove;
    function removeNode(node) {
      /* The hooked remove answers only for the vendor's
       * wrapped element; a template parse stands real, and
       * a comment stands on CharacterData's remove, not
       * Element's. */
      return boot.nativeNodeRemove
        ? callHost(boot.nativeNodeRemove, null,
            [nodeTypeOf(node), node])
        : callFn(nativeRemove, node);
    }
    var nativeQueryAllByType = {
      1: o.Element.prototype.querySelectorAll,
      9: o.Document.prototype.querySelectorAll,
      11: o.DocumentFragment.prototype.querySelectorAll
    };
    function queryAll(node, selector) {
      var type = nodeTypeOf(node);
      var path = type === 1 ? 'Element.prototype.querySelectorAll'
        : type === 9 ? 'Document.prototype.querySelectorAll'
        : type === 11
          ? 'DocumentFragment.prototype.querySelectorAll' : null;
      if (path && boot.nativeMethodCall) {
        return callHost(boot.nativeMethodCall, null,
          [path, node, [selector]]);
      }
      var fn = nativeQueryAllByType[type];
      return fn ? callFn(fn, node, selector) : [];
    }
    var nativeFirstElementChildByType = {
      1: shapeGetter('Element.prototype.firstElementChild',
        o.Element.prototype, 'firstElementChild'),
      9: shapeGetter('Document.prototype.firstElementChild',
        o.Document.prototype, 'firstElementChild'),
      11: shapeGetter('DocumentFragment.prototype.firstElementChild',
        o.DocumentFragment.prototype, 'firstElementChild')
    };
    function firstElementChildOf(node) {
      var get = nativeFirstElementChildByType[nodeTypeOf(node)];
      try { return get ? callFn(get, node) : null; }
      catch (err) { return null; }
    }
    /* Through the document as the page meets it, captured
     * before page scripts run: a page replacing
     * document.createElement must not answer for the
     * template an insertion is judged in, and the element
     * stands in the same form a page-created one does. */
    var createElementDocument = patchDocument;
    var nativeCreateElement = createElementDocument.createElement;
    function createElement(tag) {
      return callFn(nativeCreateElement, createElementDocument, tag);
    }
    var nativeGetSelection = o.getSelection;
    var nativeGetAttributeNS = o.Element.prototype.getAttributeNS;
    var nativeGetElementsByTagName = {
      1: o.Element.prototype.getElementsByTagName,
      9: o.Document.prototype.getElementsByTagName
    };
    function elementsByTag(node, tag) {
      var type = nodeTypeOf(node);
      var path = type === 1
        ? 'Element.prototype.getElementsByTagName'
        : type === 9 ? 'Document.prototype.getElementsByTagName'
        : null;
      if (path && boot.nativeMethodCall) {
        return callHost(boot.nativeMethodCall, null,
          [path, node, [tag]]);
      }
      var fn = nativeGetElementsByTagName[type];
      return fn ? callFn(fn, node, tag) : [];
    }
    var nativeChildNodes = shapeGetter(
      'Node.prototype.childNodes', o.Node.prototype, 'childNodes');
    function childNodesOf(node) {
      try { return callFn(nativeChildNodes, node); }
      catch (err) { return null; }
    }
    var NativeEvent = o.Event;
    var NativeHashChangeEvent = o.HashChangeEvent;
    var nativeOwnerDocument = shapeGetter(
      'Node.prototype.ownerDocument', o.Node.prototype,
      'ownerDocument');
    var nativeIsContentEditable = o.HTMLElement
      ? shapeGetter('HTMLElement.prototype.isContentEditable',
          o.HTMLElement.prototype, 'isContentEditable')
      : null;
    var nativeRangeCount = o.Selection
      ? shapeGetter('Selection.prototype.rangeCount',
          o.Selection.prototype, 'rangeCount') : null;
    var nativeGetRangeAt = o.Selection
      ? o.Selection.prototype.getRangeAt : null;
    var nativeIsCollapsed = o.Selection
      ? shapeGetter('Selection.prototype.isCollapsed',
          o.Selection.prototype, 'isCollapsed') : null;
    var nativeParentElement = shapeGetter(
      'Node.prototype.parentElement', o.Node.prototype,
      'parentElement');
    /* The same shape reads for the judgements below that walk
     * a live tree or name an element: an own parentNode /
     * parentElement / ownerDocument / tagName / content a page
     * defines on an element it holds must not answer for the
     * element a scan, a chain walk or a serialisation is
     * judging, any more than an own localName may. */
    function parentNodeOf(node) {
      try { return callFn(nativeParentNode, node); }
      catch (err) { return null; }
    }
    function parentElementOf(node) {
      try { return callFn(nativeParentElement, node); }
      catch (err) { return null; }
    }
    function ownerDocumentOf(node) {
      try { return callFn(nativeOwnerDocument, node); }
      catch (err) { return null; }
    }
    var nativeTagName = shapeGetter(
      'Element.prototype.tagName', o.Element.prototype, 'tagName');
    function tagNameOf(node) {
      try { return callFn(nativeTagName, node); }
      catch (err) { return undefined; }
    }
    var nativeTemplateContent = o.HTMLTemplateElement
      ? shapeGetter('HTMLTemplateElement.prototype.content',
          o.HTMLTemplateElement.prototype, 'content')
      : null;
    function templateContentOf(node) {
      try {
        return nativeTemplateContent
          ? callFn(nativeTemplateContent, node) : null;
      } catch (err) { return null; }
    }
    var nativeDocumentContentType = shapeGetter(
      'Document.prototype.contentType', o.Document.prototype,
      'contentType');
    function contentTypeOf(doc) {
      try { return callFn(nativeDocumentContentType, doc); }
      catch (err) { return undefined; }
    }
    function nodeDataOf(node) {
      if (nativeGetNodeData) {
        try { return nativeGetNodeData(node); }
        catch (err) { return undefined; }
      }
      return node && node.data;
    }
    /* The point a closed-tree walk locates a click by, and
     * the focused element it falls back to, read through
     * captures: a handler running first could otherwise
     * shadow clientX / clientY on the event, or
     * elementFromPoint / activeElement on the root, and
     * steer the walk off the element the click came from. */
    var nativeClientX = o.MouseEvent
      ? shapeGetter('MouseEvent.prototype.clientX',
          o.MouseEvent.prototype, 'clientX')
      : null;
    var nativeClientY = o.MouseEvent
      ? shapeGetter('MouseEvent.prototype.clientY',
          o.MouseEvent.prototype, 'clientY')
      : null;
    function clientXOf(ev) {
      try {
        return nativeClientX ? callFn(nativeClientX, ev) : ev.clientX;
      } catch (err) { return 0; }
    }
    function clientYOf(ev) {
      try {
        return nativeClientY ? callFn(nativeClientY, ev) : ev.clientY;
      } catch (err) { return 0; }
    }
    var nativeElementFromPoint = {
      document: o.Document.prototype.elementFromPoint || null,
      shadow: o.ShadowRoot && o.ShadowRoot.prototype.elementFromPoint
        ? o.ShadowRoot.prototype.elementFromPoint : null
    };
    function elementFromPointOf(root, x, y) {
      var fn = nodeTypeOf(root) === 9
        ? nativeElementFromPoint.document
        : nativeElementFromPoint.shadow;
      return fn ? callFn(fn, root, x, y) : null;
    }
    var nativeActiveElement = {
      document: shapeGetter('Document.prototype.activeElement',
        o.Document.prototype, 'activeElement'),
      shadow: o.ShadowRoot
        ? shapeGetter('ShadowRoot.prototype.activeElement',
            o.ShadowRoot.prototype, 'activeElement')
        : null
    };
    function activeElementOf(root) {
      var get = nodeTypeOf(root) === 9
        ? nativeActiveElement.document : nativeActiveElement.shadow;
      try { return get ? callFn(get, root) : null; }
      catch (err) { return null; }
    }
    var nativeContentWindowGetters = {
      iframe: o.HTMLIFrameElement
        ? shapeGetter('HTMLIFrameElement.prototype.contentWindow',
            o.HTMLIFrameElement.prototype, 'contentWindow')
        : null,
      frame: o.HTMLFrameElement
        ? shapeGetter('HTMLFrameElement.prototype.contentWindow',
            o.HTMLFrameElement.prototype, 'contentWindow')
        : null,
      object: o.HTMLObjectElement
        ? shapeGetter('HTMLObjectElement.prototype.contentWindow',
            o.HTMLObjectElement.prototype, 'contentWindow')
        : null,
      embed: o.HTMLEmbedElement
        ? shapeGetter('HTMLEmbedElement.prototype.contentWindow',
            o.HTMLEmbedElement.prototype, 'contentWindow')
        : null
    };
    var nativeAttrName = o.Attr
      ? shapeGetter('Attr.prototype.name', o.Attr.prototype, 'name')
      : null;
    var nativeOwnerElement = o.Attr
      ? shapeGetter('Attr.prototype.ownerElement',
          o.Attr.prototype, 'ownerElement')
      : null;
    var nativeAttrLocalName = o.Attr
      ? shapeGetter('Attr.prototype.localName',
          o.Attr.prototype, 'localName')
      : null;
    function attrNameOf(attr) {
      try {
        return nativeAttrName ? callFn(nativeAttrName, attr) : undefined;
      } catch (err) { return undefined; }
    }
    function attrLocalNameOf(attr) {
      try {
        return nativeAttrLocalName
          ? callFn(nativeAttrLocalName, attr) : undefined;
      } catch (err) { return undefined; }
    }
    function ownerElementOf(attr) {
      try {
        return nativeOwnerElement
          ? callFn(nativeOwnerElement, attr) : null;
      } catch (err) { return null; }
    }
    /* An Attr's namespace stands on Attr.prototype: the
     * Element.prototype getter namespaceOf reads refuses an
     * Attr receiver, so an attribute is judged through this
     * one. */
    var nativeAttrNamespace = o.Attr
      ? shapeGetter('Attr.prototype.namespaceURI',
          o.Attr.prototype, 'namespaceURI')
      : null;
    /* The boot descriptor store carries no Attr value entry,
     * so this one stands on the captured getter itself; the
     * brand check in the native getter rejects a forged attr. */
    var nativeAttrValue = o.Attr
      ? nativeGetter(o.Attr.prototype, 'value')
      : null;
    var nativeCommonAncestor = o.Range
      ? shapeGetter('Range.prototype.commonAncestorContainer',
          o.Range.prototype, 'commonAncestorContainer')
      : null;
    /* Captured before page scripts run: a page replacing an element's
     * own addEventListener must not be able to drop the listeners the
     * link handling registers on that element. */
    var nativeAddEventListener = o.EventTarget.prototype.addEventListener;
    var nativeRemoveEventListener =
      o.EventTarget.prototype.removeEventListener;
    /* The drag data methods, captured the same way: a page
     * handler running before the dragstart scrub below could
     * otherwise replace clearData on the event's dataTransfer
     * with a throwing or silent stand-in and keep its
     * DownloadURL entry, which the browser downloads directly
     * on a drop to the desktop. */
    var nativeDataTransferClearData = o.DataTransfer
      ? o.DataTransfer.prototype.clearData : null;
    var nativeDataTransferGetData = o.DataTransfer
      ? o.DataTransfer.prototype.getData : null;
    var nativeDataTransferSetData = o.DataTransfer
      ? o.DataTransfer.prototype.setData : null;
    var nativeDataTransferMozSetDataAt = o.DataTransfer
      ? o.DataTransfer.prototype.mozSetDataAt : null;
    /* The event and drag-data accessors the drag, copy, paste
     * and drop judgements below read through, captured the
     * same way: those listeners stand in the bubble phase
     * after the page's own handlers - a paste the page claimed
     * keeps its insertion - so a handler running first could
     * otherwise shadow inputType, dataTransfer,
     * clipboardData, types, defaultPrevented, target or
     * preventDefault on the event, or getData on its
     * dataTransfer, and the judgement would read the shadow
     * and let the native insertion place the markup's
     * addresses as written, fetched directly. Where a capture
     * does not stand the plain read stands in its place, as
     * the drag data methods above fall back. */
    var nativeEventDefaultPrevented =
      nativeGetter(o.Event.prototype, 'defaultPrevented');
    var nativeEventTarget = nativeGetter(o.Event.prototype, 'target');
    var nativeEventType = nativeGetter(o.Event.prototype, 'type');
    var nativeEventIsTrusted =
      nativeGetter(o.Event.prototype, 'isTrusted');
    var nativeEventComposedPath = o.Event.prototype.composedPath;
    var nativeEventPreventDefault = o.Event.prototype.preventDefault;
    var nativeInputType = o.InputEvent
      ? nativeGetter(o.InputEvent.prototype, 'inputType') : null;
    var nativeInputDataTransfer = o.InputEvent
      ? nativeGetter(o.InputEvent.prototype, 'dataTransfer') : null;
    var nativeDragDataTransfer = o.DragEvent
      ? nativeGetter(o.DragEvent.prototype, 'dataTransfer') : null;
    var nativeClipboardData = o.ClipboardEvent
      ? nativeGetter(o.ClipboardEvent.prototype, 'clipboardData')
      : null;
    var nativeDataTransferTypes = o.DataTransfer
      ? nativeGetter(o.DataTransfer.prototype, 'types') : null;
    var nativeDataTransferDropEffect = o.DataTransfer
      ? objectGetOwnPropertyDescriptor(
          o.DataTransfer.prototype, 'dropEffect') : null;
    var nativeDesignMode = o.Document
      ? nativeGetter(o.Document.prototype, 'designMode') : null;
    function eventDefaultPrevented(ev) {
      return nativeEventDefaultPrevented
        ? callFn(nativeEventDefaultPrevented, ev)
        : ev.defaultPrevented;
    }
    function preventEventDefault(ev) {
      try {
        if (nativeEventPreventDefault) {
          callFn(nativeEventPreventDefault, ev);
        } else {
          ev.preventDefault();
        }
      } catch (ignore) { /* the insertion stands as it does */ }
    }
    function dataTransferTypes(dt) {
      return nativeDataTransferTypes
        ? callFn(nativeDataTransferTypes, dt) : dt.types;
    }
    function dataTransferGetData(dt, type) {
      return nativeDataTransferGetData
        ? callFn(nativeDataTransferGetData, dt, type)
        : dt.getData(type);
    }
    var getAttr = o.Element.prototype.getAttribute;
    var setAttr = o.Element.prototype.setAttribute;
    var removeAttr = o.Element.prototype.removeAttribute;
    var hasAttr = o.Element.prototype.hasAttribute;
    var getAttrNames = o.Element.prototype.getAttributeNames;
    var getAttrNode = o.Element.prototype.getAttributeNode;
    /* The native shadowRoot getter, captured the same way: a
     * shadowRoot the page defines on a host, reading null,
     * must not hide an open tree from the scans that enter it. */
    var nativeShadowRoot = shapeGetter(
      'Element.prototype.shadowRoot', o.Element.prototype,
      'shadowRoot');
    function getShadowRoot(el) {
      if (!nativeShadowRoot) return null;
      try { return callFn(nativeShadowRoot, el); }
      catch (err) { return null; }
    }
    /* This document's own shape, read through the getters and
     * methods standing at install: window.document itself
     * cannot be replaced, but a page defining baseURI, body
     * or documentElement on the document (or replacing
     * querySelector on its prototype) must not answer for
     * the base an address resolves against or the tree a
     * scan walks. The baseURI getter captured is the vendor
     * one, answering the real base as a live read does. */
    var nativeBaseURI = nativeGetter(
        o.Document && o.Document.prototype, 'baseURI') ||
      nativeGetter(o.Node && o.Node.prototype, 'baseURI');
    function documentBaseURI() {
      return nativeBaseURI
        ? callFn(nativeBaseURI, patchDocument)
        : patchDocument.baseURI;
    }
    /* The same read where a failure must not escape into a
     * caller that would then leave the address it was judging
     * standing as written: null, and the caller judges the
     * address on its own form instead (toAbsolute). */
    function safeDocumentBaseURI() {
      try { return documentBaseURI(); } catch (err) { return null; }
    }
    var nativeDocumentURL = nativeGetter(
      o.Document && o.Document.prototype, 'URL');
    function documentURL() {
      return nativeDocumentURL
        ? callFn(nativeDocumentURL, patchDocument)
        : patchDocument.URL;
    }
    var nativeReadyState = nativeGetter(
      o.Document && o.Document.prototype, 'readyState');
    function documentReadyState() {
      return nativeReadyState
        ? callFn(nativeReadyState, patchDocument)
        : patchDocument.readyState;
    }
    var nativeDocumentElement = nativeGetter(
      o.Document && o.Document.prototype, 'documentElement');
    function documentElementOf() {
      try {
        return nativeDocumentElement
          ? callFn(nativeDocumentElement, patchDocument)
          : patchDocument.documentElement;
      } catch (err) { return null; }
    }
    var nativeDocumentBody = nativeGetter(
        o.Document && o.Document.prototype, 'body') ||
      nativeGetter(o.HTMLDocument && o.HTMLDocument.prototype,
        'body');
    function documentBodyOf() {
      try {
        return nativeDocumentBody
          ? callFn(nativeDocumentBody, patchDocument)
          : patchDocument.body;
      } catch (err) { return null; }
    }
    var nativeFullscreenElement = nativeGetter(
      o.Document && o.Document.prototype, 'fullscreenElement');
    var nativeWebkitFullscreenElement = nativeGetter(
      o.Document && o.Document.prototype,
      'webkitFullscreenElement');
    function fullscreenElementOf() {
      try {
        return (nativeFullscreenElement
            ? callFn(nativeFullscreenElement, patchDocument)
            : null) ||
          (nativeWebkitFullscreenElement
            ? callFn(nativeWebkitFullscreenElement, patchDocument)
            : null);
      } catch (err) { return null; }
    }
    var nativeGetElementById = patchDocument.getElementById;
    var nativeCreateTextNode = patchDocument.createTextNode;
    var nativeAppendChildFn = o.Node && o.Node.prototype.appendChild;
    var nativeInsertBefore = o.Node && o.Node.prototype.insertBefore;
    var nativeImplementation = null;
    try {
      var implementationGetter = nativeGetter(
        o.Document && o.Document.prototype, 'implementation');
      nativeImplementation = implementationGetter
        ? callFn(implementationGetter, patchDocument)
        : patchDocument.implementation;
    } catch (err) { /* no inert document stands */ }
    var nativeCreateHTMLDocument = nativeImplementation &&
      nativeImplementation.createHTMLDocument;
    var nativeImportNode = patchDocument.importNode;
    var nativeCreateDocumentFragment =
      patchDocument.createDocumentFragment;
    var nativeCloneNode = o.Node && o.Node.prototype.cloneNode;

    /* Calls into the shell / host realm: an exception there must reach
     * the page as a page-realm Error, never as a foreign-realm object
     * whose constructor leads back to the shell. */
    function pageError(err) {
      var message = 'The operation failed.';
      try {
        if (err && typeof err.message === 'string' && err.message) message = err.message;
      } catch (ignore) { /* keep the generic message */ }
      var out = new NativeError(message);
      try {
        if (err && typeof err.name === 'string' && err.name) out.name = err.name;
      } catch (ignore) { /* ignore */ }
      return out;
    }
    function callHost(fn, thisArg, args) {
      try {
        return applyFn(fn, thisArg, args);
      } catch (err) {
        throw pageError(err);
      }
    }
    function callShell(method, args) {
      return callHost(shell[method], shell, args);
    }

    /* An event the shell names for the user, with the real site:
     *   notify({ opener, kind, ... }) -> boolean
     * kind is clipboard-write / fullscreen / fullscreen-exit /
     * download-failed / opaque-navigation-blocked / dialog-suppressed /
     * plaintext-fragment. A failed download carries its filename
     * suggestion as detail; a suppressed dialog its type as detail;
     * nothing else about the page crosses. A successful download is
     * reported by the shell itself when it saves the fetched blob
     * (saveDownload on the bridge). The shell derives the tab and the
     * real origin from the opener document, deduplicates repeats and
     * decides how each kind is shown. Without the method the event
     * is simply not reported. */
    function notifyShell(kind, extra) {
      if (!shell || typeof shell.notify !== 'function') return;
      var req = { opener: o, kind: kind };
      if (extra) {
        for (var key in extra) {
          if (callFn(hasOwnPropertyFn, extra, key)) {
            req[key] = extra[key];
          }
        }
      }
      try { callShell('notify', [req]); } catch (err) { /* ignore */ }
    }

    /* A one-off action the shell confirms with the user:
     *   confirmAction({ opener, kind, scheme }, respond) -> boolean
     * kind is external-scheme, for a trusted click on a link whose
     * scheme is not http(s) and not one of the known external
     * schemes. respond(allowed) is called exactly once,
     * asynchronously; no method, or any failure, is a refusal.
     * The answer is delivered by callback, never by a promise
     * the page could replace (see the captured Promise above),
     * and always asynchronously, as a promise reaction stood. */
    function confirmShellAction(kind, extra, callback) {
      var delivered = false;
      var deliver = function (allowed) {
        if (delivered) return;
        delivered = true;
        callFn(nativeQueueMicrotask, o, function () {
          callback(allowed === true);
        });
      };
      if (!shell || typeof shell.confirmAction !== 'function') {
        deliver(false);
        return;
      }
      var req = { opener: o, kind: kind };
      if (extra) {
        for (var key in extra) {
          if (callFn(hasOwnPropertyFn, extra, key)) {
            req[key] = extra[key];
          }
        }
      }
      try {
        callShell('confirmAction', [req, deliver]);
      } catch (err) {
        deliver(false);
      }
    }



    /* ---- frame topology ------------------------------------------------ */
    // The tab's top document is the frame the shell created; Scramjet tells
    // us whether this document is it. For nested frames, parent/top are the
    // proxied ancestors (Scramjet masks the shell out of the chain).
    function isTabTop() {
      return boot.isTopLevel || tabTop === o;
    }

    /* An opaque-origin document (a data: document, a sandboxed
     * frame without allow-same-origin) is opaque for identity:
     * permissions, URL reads and dialog headings judge it so. The
     * vendor origin trap answers 'null' for every about: document
     * too - a srcdoc frame's address has no origin of its own -
     * sandboxed or not, so identity alone cannot judge its
     * navigation: an about: document stands on its embedder and
     * its restrictions arrive in boot.sandboxRestrictions, as a
     * sandboxed src frame's do, and the sandbox tokens alone
     * decide its pop-ups and top navigation, as a browser's do.
     * Only an opaque document that is not an about: document
     * (boot.aboutDocument, the plugin below) gets no new tabs
     * and no top navigation at all. */
    function isOpaque() {
      return documentOrigin === null || documentOrigin === 'null';
    }
    function opaqueNavigation() {
      return isOpaque() && !boot.aboutDocument;
    }

    /* The sandbox restrictions on this document: one token list per
     * sandboxed ancestor frame. A capability stands only when every
     * list allows it, as the sandboxing flags accumulate down the
     * frame tree. allow-scripts is not judged here - the document
     * already runs scripts same-origin, which is what lets the
     * proxy work at all - so a frame sandboxed without
     * allow-scripts still runs its scripts. allow-same-origin is
     * judged by the plugin for storage and cookies
     * (__yoroxySandboxOpaque) and by the vendor window judge for
     * DOM access: a document under a list without it reaches its
     * embedder only through the facade. Every other named
     * restriction is enforced at the points below. */
    var sandboxRestrictions = arrayIsArray(boot.sandboxRestrictions)
      ? boot.sandboxRestrictions : [];
    function sandboxAllows(token) {
      for (var i = 0; i < sandboxRestrictions.length; i++) {
        var list = sandboxRestrictions[i];
        if (!arrayIsArray(list) || indexOfOf(list, token) === -1) return false;
      }
      return true;
    }
    /* Top navigation under the sandbox tokens: allow-top-navigation
     * outright, allow-top-navigation-by-user-activation only with a
     * trusted gesture behind the request or transient activation
     * standing (a script click inside a real click's handler). */
    function transientActivation(trusted) {
      if (trusted) return true;
      return userActivationActive() === true;
    }
    function sandboxTopNavigationAllowed(trusted) {
      if (sandboxAllows('allow-top-navigation')) return true;
      if (!sandboxAllows('allow-top-navigation-by-user-activation')) {
        return false;
      }
      return transientActivation(trusted);
    }
    function sandboxPopupAllowed() {
      return sandboxAllows('allow-popups');
    }
    /* A hand-off to a non-http(s) scheme under the sandbox
     * tokens: each restriction list clears it with
     * allow-top-navigation-to-custom-protocols, or with
     * allow-popups or allow-top-navigation, either of which
     * makes that token redundant, or with
     * allow-top-navigation-by-user-activation behind a trusted
     * gesture. A list with none of them keeps the hand-off
     * blocked, a self target included: the external software
     * opening is what the restriction governs, not the frame
     * the navigation names. */
    function sandboxCustomProtocolAllowed(trusted) {
      for (var i = 0; i < sandboxRestrictions.length; i++) {
        var list = sandboxRestrictions[i];
        if (!arrayIsArray(list)) return false;
        if (indexOfOf(list, 'allow-top-navigation-to-custom-protocols') !== -1 ||
            indexOfOf(list, 'allow-popups') !== -1 ||
            indexOfOf(list, 'allow-top-navigation') !== -1) {
          continue;
        }
        if (indexOfOf(list, 'allow-top-navigation-by-user-activation') !== -1 &&
            transientActivation(trusted)) {
          continue;
        }
        return false;
      }
      return true;
    }
    /* This document stands sandbox-opaque (a list without
     * allow-same-origin): its own requests carry no cookies, an
     * Origin of "null", no Referer and a cross-site fetch site,
     * which the vendor judge reads off the $so mark on the
     * address (vendor/scramjet/UPSTREAM.md). A navigation into
     * a new top-level context (a pop-up tab, the tab's top
     * document) is the $so=3 form instead: the same opaque
     * initiator headers, but the top-level cookie set a browser
     * sends there. */
    function sandboxOpaqueDocument() {
      return listSome(sandboxRestrictions, function (list) {
        return arrayIsArray(list) &&
          indexOfOf(list, 'allow-same-origin') === -1;
      });
    }
    /* The restrictions a pop-up this document opens inherits:
     * every sandbox list on it that does not name
     * allow-popups-to-escape-sandbox, as a browser carries the
     * sandboxing flags into the auxiliary context. The shell
     * tab the pop-up becomes stands under them from its first
     * document (bridge-proxy.js, the plugin below). */
    function popupSandboxRestrictions() {
      var out = [];
      listForEach(sandboxRestrictions, function (list) {
        if (arrayIsArray(list) &&
            indexOfOf(list, 'allow-popups-to-escape-sandbox') === -1) {
          pushItem(out, sliceOf(list));
        }
      });
      return out;
    }
    /* The reason a blocked plan carries: an opaque origin is named to
     * the user through the shell, a sandbox restriction is the site's
     * own embedding choice and stays silent, as a browser's is. */
    function blockedReason() {
      return opaqueNavigation() ? 'opaque' : 'sandbox';
    }

    /* ---- user-activation bookkeeping (pop-up blocking) ----------------- */
    var gesture = { count: 0, used: 0 }; // activation from before this document does not count
    listForEach(['pointerdown', 'keydown'], function (type) {
      callFn(nativeAddEventListener, o, type, function (ev) {
        if (ev.isTrusted) gesture.count++;
      }, true);
    });
    // true = script may open a tab now (activation consumed), false = blocked,
    // null = userActivation unavailable (the shell rate-limits instead)
    function claimActivation() {
      var active = userActivationActive();
      if (active === null) return null;
      if (!active || gesture.used === gesture.count) return false;
      gesture.used = gesture.count;
      return true;
    }

    /* ---- URL helpers --------------------------------------------------- */
    // Absolute real http(s) URL or null. document.baseURI and the href /
    // action getters are hooked by Scramjet to report real URLs. An
    // about: document's baseURI is its own address, which no relative
    // reference resolves against; it stands on its embedder's base
    // instead (boot.documentBaseUrl, the plugin below), as a browser
    // resolves a srcdoc document's references against its embedder.
    function toAbsolute(raw) {
      try {
        var base = documentBaseURI();
        if (!regexpTest(/^https?:\/\//i, base) && boot.documentBaseUrl) {
          base = boot.documentBaseUrl;
        }
        var u = new NativeURL(NativeString(raw), base);
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
      } catch (err) {
        /* An address naming its own host needs no base: where
         * the base read itself fails (the vendor baseURI getter
         * answers through intrinsics the page replaced), the
         * absolute form still judges and scrubs. Judged by the
         * URL parser against two dummy hosts, as insertUrlKind
         * judges: an address naming its own host - the
         * protocol-relative and backslash forms included -
         * resolves to the same href against either, a relative
         * reference to each dummy's own and answers null. The
         * dummy scheme is this document's, so a protocol-
         * relative address keeps the scheme a browser would
         * give it. */
        try {
          var here = currentRealUrl();
          var scheme = here &&
              (here.protocol === 'http:' || here.protocol === 'https:')
            ? here.protocol : 'https:';
          var solo = new NativeURL(NativeString(raw),
            scheme + '//a.invalid/');
          if ((solo.protocol !== 'http:' &&
              solo.protocol !== 'https:') || !solo.host) {
            return null;
          }
          return solo.href === new NativeURL(NativeString(raw),
            scheme + '//b.invalid/').href ? solo.href : null;
        } catch (err2) {
          return null;
        }
      }
    }

    /* The document base as an absolute http(s) address, or
     * null: the fallback where a submission or a refresh
     * names no address of its own. Read through
     * safeDocumentBaseURI, so a base read that throws answers
     * null instead of escaping into the caller - an argument
     * evaluated before toAbsolute could judge it. */
    function documentBaseAbsolute() {
      var base = safeDocumentBaseURI();
      return base ? toAbsolute(base) : null;
    }

    /* The scheme a raw href / action / window.open argument names, as
     * the URL parser reads it: tabs and newlines anywhere in the value
     * and leading C0 controls and spaces are stripped by the parser,
     * so the scheme is taken from the parsed form, never matched
     * against the raw text. A relative reference resolves against the
     * dummy base and reports its scheme. */
    function schemeOf(raw) {
      try {
        return new NativeURL(NativeString(raw), 'http://scheme.invalid/').protocol;
      } catch (err) {
        return null;
      }
    }

    /* data: / blob: / about: documents are not proxied pages; letting
     * one load would put an unpatched document in the tab. */
    function isBlockedScheme(raw) {
      var scheme = schemeOf(raw);
      return scheme === 'data:' || scheme === 'blob:' || scheme === 'about:';
    }

    /* External schemes a trusted click keeps its native behaviour
     * for: they hand a well-known kind of address to another app,
     * and the browser or that app shows what will happen. Any other
     * non-http(s) scheme is unknown here and needs the shell's
     * confirmation on top of the trusted click; a click the page
     * itself dispatched never reaches an external scheme. */
    var KNOWN_EXTERNAL_SCHEMES = objectCreate(null);
    listForEach(['mailto:', 'tel:', 'sms:'], function (scheme) {
      KNOWN_EXTERNAL_SCHEMES[scheme] = true;
    });

    /* Exactly about:blank, as the URL parser reads the value. */
    function isAboutBlank(raw) {
      try {
        return new NativeURL(NativeString(raw), 'http://scheme.invalid/').href === 'about:blank';
      } catch (err) {
        return false;
      }
    }

    /* The origin of a real URL, or null when it does not parse. */
    function originOf(url) {
      try { return new NativeURL(url).origin; } catch (err) { return null; }
    }

    /* The origin a blob: address names, or null when it names
     * none a URL parser reads. An opaque origin's blob names
     * "null", as the address handed out for one does. */
    function blobEmbeddedOrigin(text) {
      try {
        return new NativeURL(sliceOf(text, 5)).origin;
      } catch (err) {
        return regexpTest(/^blob:null\//i, text) ? 'null' : null;
      }
    }

    /* Two parsed real URLs naming the same document, fragment aside. */
    function sameDocument(a, b) {
      return !!a && !!b && a.origin === b.origin &&
        a.pathname === b.pathname && a.search === b.search;
    }

    /* The proxied path for a real URL under this tab's frame prefix: the
     * codec (common/url-codec.js) over the whole URL without its
     * fragment, and the fragment through the same codec after the '#',
     * exactly as Scramjet's own rewriting writes it. Building it
     * directly keeps a navigation inside this tab's frame prefix
     * whichever frame it targets. */
    /* The site a real URL stands on, scheme included, judged by
     * the vendor cookie judge's own registrable-domain rule
     * (Public Suffix List included), handed over through boot so
     * the list stands in scramjet.js alone. Without it the origin
     * itself stands as the site, which judges a subdomain
     * navigation third-party rather than first-party. */
    function cookieSiteOf(u) {
      return boot.siteOfOrigin
        ? callHost(boot.siteOfOrigin, null, [u.origin])
        : u.origin;
    }

    /* The referrer policy tokens a browser judges, the same set
     * the vendor client getter and the service worker parse
     * judge: a value naming none of them stands dropped and
     * the default judges, never carried plain in a query. */
    var REFERRER_POLICIES = {
      'no-referrer': true,
      'no-referrer-when-downgrade': true,
      'same-origin': true,
      origin: true,
      'strict-origin': true,
      'origin-when-cross-origin': true,
      'strict-origin-when-cross-origin': true,
      'unsafe-url': true
    };
    function referrerPolicyToken(value) {
      if (typeof value !== 'string') return null;
      var token = stringToLowerCase(stringTrim(value));
      return REFERRER_POLICIES[token] ? token : null;
    }

    /* `subframe` marks a navigation of a nested frame: the vendor
     * judge then carries cookies as a browser carries them into
     * a subframe, never the Lax set a top-level navigation gets.
     * Every target names this document's origin as its initiator
     * in codec form, and a third-party context as $tp=1, so the
     * judge needs neither the frame being navigated nor a plain
     * real URL in the query. */
    function proxiedTarget(url, prefix, subframe, referrerPolicy,
        opaqueMark, referrerSource) {
      var u = new NativeURL(url);
      var hash = u.hash;
      u.hash = '';
      var params = [];
      if (cookieInitiatorOrigin) {
        pushItem(params, '$io=' + codecEncode(cookieInitiatorOrigin));
      }
      if (subframe) pushItem(params, '$iframe=1');
      var third = cookieThirdParty;
      if (!third && subframe && cookieTopOrigin) {
        try {
          third = cookieSiteOf(new NativeURL(cookieTopOrigin)) !==
            cookieSiteOf(u);
        } catch (err) { /* no top origin to judge against */ }
      }
      if (third) pushItem(params, '$tp=1');
      /* An address this patch writes for a sandbox-opaque
       * document carries its mark, as an address the vendor
       * rewriting writes in that document does; without it a
       * form GET or a meta refresh the patch plans itself went
       * out with the site's cookies and a same-origin fetch
       * site. A caller naming another top-level context passes
       * the $so=3 form, or no mark where the destination is
       * not this document's to judge. */
      var mark = opaqueMark === undefined
        ? (sandboxOpaqueDocument() ? '1' : null) : opaqueMark;
      if (mark) pushItem(params, '$so=' + mark);
      /* The referrer policy stands as $rfp and the referrer
       * source as $rfs in codec form: a navigation into a frame
       * other than this one is judged by this document, never
       * by the document standing in the destination frame,
       * which the vendor judge would otherwise read as the
       * client. An empty source names no referrer. */
      var policy = referrerPolicyToken(referrerPolicy);
      if (policy) pushItem(params, '$rfp=' + policy);
      if (typeof referrerSource === 'string') {
        pushItem(params, '$rfs=' +
          (referrerSource ? codecEncode(referrerSource) : ''));
      }
      /* Absolute on this app's origin, never a bare path: a
       * page base naming the real origin would resolve a
       * relative proxied address against that origin and send
       * the request there directly. */
      var origin = '';
      try {
        var appOrigin = getLocation(o).origin;
        if (appOrigin && appOrigin !== 'null') origin = appOrigin;
      } catch (err) { /* the path form stands */ }
      return origin + (prefix || framePrefix) + codecEncode(u.href) +
        (params.length ? '?' + listJoin(params, '&') : '') +
        (hash ? '#' + codecEncode(sliceOf(hash, 1)) : '');
    }

    /* A fragment in proxied form read back as the real fragment, in
     * its serialised form. Fragment position only: a literal leading
     * '~' is fragment text (a page script assigning location.hash
     * writes it unencoded), never the encoded-URL marker, and only
     * the codec's leading escapes are read back: %7E as '~', and
     * %257E / %25257E ... one level (url-codec.js). */
    function decodeFragment(frag) {
      if (sliceOf(frag, 0, 3) === '%7E') return '~' + sliceOf(frag, 3);
      return regexpTest(/^%25(?:25)*7E/, frag) ? '%' + sliceOf(frag, 3) : frag;
    }

    /* The real URL inside a proxied location href, or null when the
     * href is not under this tab's frame prefix. */
    function decodeProxied(href) {
      var u = new NativeURL(href);
      if (!framePrefix || indexOfOf(u.pathname, framePrefix) !== 0) return null;
      return new NativeURL(codecDecode(sliceOf(u.pathname, framePrefix.length)) +
        (u.hash ? '#' + decodeFragment(sliceOf(u.hash, 1)) : ''));
    }

    /* This document as a navigation's referrer source: its own
     * real address, or for an about: document (srcdoc,
     * about:blank) its embedder's, which is the origin it
     * stands on. A sandbox-opaque document names none. */
    function navigationReferrerUrl() {
      if (sandboxOpaqueDocument()) return '';
      var here = currentRealUrl();
      if (here && regexpTest(/^https?:$/, here.protocol)) return here.href;
      return boot.documentBaseUrl || '';
    }

    /* Navigate a frame to a real URL: a frame of this tab
     * under its prefix, a frame of another tab under the
     * prefix the caller names for that tab. */
    function navigateWindow(w, url, referrerPolicy, prefix) {
      var target = proxiedTarget(url, prefix || null,
        w !== tabTop, referrerPolicy,
        sandboxOpaqueDocument()
          ? (w === tabTop && w !== o ? '3' : '1') : null,
        navigationReferrerUrl());
      // The hooked location.assign would rewrite the proxied path again;
      // assign it on the real location instead.
      try {
        if (nativeAssign) nativeAssign(w, target);
        else w.location.assign(target);
      } catch (err) {
        /* A frame of another tab that refuses the assignment
         * stands un-navigated: this document never takes a
         * navigation meant for it. */
        if (prefix) return;
        if (nativeAssign) nativeAssign(o, target);
        else o.location.assign(target);
      }
    }

    // Replace-navigate a frame of this tab to a real URL.
    function navigateWindowReplace(w, url) {
      var target = proxiedTarget(url, null, w !== tabTop, null,
        sandboxOpaqueDocument()
          ? (w === tabTop && w !== o ? '3' : '1') : null,
        navigationReferrerUrl());
      try {
        if (nativeReplace) nativeReplace(w, target);
        else if (nativeAssign) nativeAssign(w, target);
        else stringReplace(w.location, target);
      } catch (err) {
        navigateWindow(w, url);
      }
    }

    /* ---- target handling ----------------------------------------------- */
    /* Link / form target attributes are trimmed, as browsers trim them.
     * A window.open name is exact: only the keywords match (ASCII
     * case-insensitively), surrounding spaces make it a named context. */
    function parseTarget(raw, trim) {
      var t = NativeString(raw == null ? '' : raw);
      if (trim !== false) t = stringTrim(t);
      var l = stringToLowerCase(t);
      if (!t || l === '_self') return { kind: 'self' };
      if (l === '_blank') return { kind: 'blank' };
      if (l === '_top') return { kind: 'top' };
      if (l === '_parent') return { kind: 'parent' };
      return { kind: 'named', name: t };
    }

    /* rel=noopener / noreferrer on a link, area or form. noreferrer
     * implies noopener. */
    function relFlags(el) {
      var rel = stringSplit(stringToLowerCase((callFn(getAttr, el, 'rel') || '')), /\s+/);
      var noreferrer = indexOfOf(rel, 'noreferrer') !== -1;
      return { noopener: noreferrer || indexOfOf(rel, 'noopener') !== -1, noreferrer: noreferrer };
    }

    function elementTarget(el, attr) {
      var t = callFn(getAttr, el, attr);
      /* An empty target/formtarget is _self; only an absent one falls
       * back to <base target>. */
      if (t === null && attr === 'target') {
        var b = queryAll(patchDocument, 'base[target]')[0];
        if (b) t = callFn(getAttr, b, 'target');
      }
      return t;
    }

    /* 'blocked': the request is swallowed (opaque origin, or a
     * sandbox restriction without the token that allows it).
     * trusted is the gesture behind the request, for
     * allow-top-navigation-by-user-activation. */
    function resolveMode(t, noopener, trusted) {
      if (t.kind === 'self' || !shell) return 'self';
      switch (t.kind) {
        case 'blank':
          return opaqueNavigation() || !sandboxPopupAllowed() ? 'blocked' : 'fg';
        case 'named': {
          if (opaqueNavigation()) return 'blocked';
          /* noopener / noreferrer sever only a context the
           * navigation creates: a frame already standing under
           * the name is navigated as it stands, as a browser
           * navigates it, cookies and headers included. */
          var found = findNavigableFrameByName(t.name);
          if (found === tabTop && !isTabTop()) {
            return sandboxTopNavigationAllowed(trusted)
              ? 'named' : 'blocked';
          }
          if (found) return 'named';
          /* No frame of this tab carries the name: the shell tab
           * that claimed it is reused, or a new tab claims it
           * (runPlan / prepareFormTarget). A noopener target
           * claims nothing and opens unnamed, as window.open
           * with noopener does. */
          return sandboxPopupAllowed()
            ? (noopener ? 'fg' : 'named') : 'blocked';
        }
        case 'top':
          if (isTabTop()) return 'self';
          return opaqueNavigation() || !sandboxTopNavigationAllowed(trusted)
            ? 'blocked' : 'top';
        case 'parent':
          if (isTabTop()) return 'self';
          if (opaqueNavigation()) return 'blocked';
          if (getParent(o) === tabTop &&
              !sandboxTopNavigationAllowed(trusted)) return 'blocked';
          return 'parent';
      }
      return 'self';
    }

    /* The frame of this tab a named target may navigate: a
     * sandboxed document reaches only itself, its descendants
     * and (by the top-navigation tokens, judged by the
     * caller) the tab's top document by name; a named frame
     * outside that subtree is a new browsing context in a
     * browser, never the sibling frame standing there, so it
     * is not found here and the pop-up rules decide instead. */
    function findNavigableFrameByName(name) {
      var found = findFrameByName(name);
      if (!found || !sandboxRestrictions.length ||
          found === o || found === tabTop) return found;
      for (var w = found; w && w !== tabTop;) {
        var parent = getParent(w);
        if (!parent || parent === w) break;
        if (parent === o) return found;
        w = parent;
      }
      return null;
    }

    function findFrameByName(name) {
      var queue = [tabTop];
      for (var head = 0; head < queue.length; head++) {
        var w = queue[head];
        try {
          if (w.name === name) return w;
          var childFrames = getFrames(w);
          for (var i = 0; i < childFrames.length; i++) pushItem(queue, childFrames[i]);
        } catch (err) { /* inaccessible frame */ }
      }
      return null;
    }

    // Temporarily replaces the target attribute with _self so the browser's
    // own default action can never open a real window or navigate the shell.
    function neutralize(el, attr, value) {
      var neutral = value || '_self';
      var had = callFn(hasAttr, el, attr);
      var old = had ? callFn(getAttr, el, attr) : null;
      var done = false;
      callFn(setAttr, el, attr, neutral);
      function restore(force) {
        if (done) return;
        /* Only undo our own change: if the page set the attribute in the
         * meantime, its value stands. `force` is for values we set
         * ourselves after neutralizing (a POST frame name), and the
         * timer below firing while such a value stands must not spend
         * the restore before the forced call runs. */
        try {
          if (!force && callFn(getAttr, el, attr) !== neutral) return;
        } catch (err) { return; }
        done = true;
        if (had) callFn(setAttr, el, attr, old);
        else callFn(removeAttr, el, attr);
      }
      callFn(nativeSetTimeout, o, restore, 0);
      return restore;
    }

    /* ---- talking to the shell ------------------------------------------ */
    function openInShell(url, active, name, source, flags) {
      flags = flags || {};
      if (opaqueNavigation() || !shell || !sandboxPopupAllowed()) return null;
      var userActivated = source === 'script' ? claimActivation() : true;
      try {
        /* The shell navigates the new tab itself, so no Referer from this
         * page is sent; that is what noreferrer asks for. */
        return callShell('openTab', [{
          url: url,
          active: active,
          name: flags.noopener ? null : (name || null),
          opener: o,
          noopener: !!flags.noopener,
          noreferrer: !!flags.noreferrer,
          sandboxOpaque: sandboxOpaqueDocument(),
          userActivated: userActivated,
          source: source,
          sandboxRestrictions: popupSandboxRestrictions()
        }]);
      } catch (err) {
        /* No shell answer, no navigation: falling back to
         * navigating this frame would take the opener to an
         * address a new tab was asked for. The caller answers
         * as a blocked pop-up does. */
        return null;
      }
    }

    function openNamed(url, name, source, flags) {
      var frame = findNavigableFrameByName(name);
      if (frame) {
        /* A form's rel=noreferrer does not suppress the
         * Referer into a frame already standing, as a
         * browser sends it there; a link's does. */
        navigateWindow(frame, url,
          flags && flags.noreferrer && !flags.form
            ? 'no-referrer' : null);
        return null;
      }
      return openInShell(url, true, name, source, flags);
    }

    function runPlan(plan) {
      if (!shell) {
        navigateWindow(o, plan.url);
        return;
      }
      switch (plan.mode) {
        case 'blocked':
          return;
        case 'fg':
        case 'bg':
          /* A modifier click on a named target keeps the name:
           * the tab it opens (in the background for Ctrl) claims
           * it, and a later plain click reuses that tab. */
          openInShell(plan.url, plan.mode === 'fg', plan.name || null,
            plan.source, plan);
          return;
        case 'named':
          openNamed(plan.url, plan.name, plan.source, plan);
          return;
        case 'top':
          if (!opaqueNavigation() &&
              sandboxTopNavigationAllowed(plan.source === 'link')) {
            navigateWindow(tabTop, plan.url,
              plan.noreferrer && !plan.form ? 'no-referrer' : null);
          }
          return;
        case 'parent':
          if (getParent(o) !== tabTop ||
              sandboxTopNavigationAllowed(plan.source === 'link')) {
            navigateWindow(getParent(o), plan.url,
              plan.noreferrer && !plan.form ? 'no-referrer' : null);
          }
          return;
        default:
          navigateWindow(o, plan.url);
      }
    }

    /* ---- links (<a>, <area>, SVG <a>) ---------------------------------- */
    var pending = new NativeWeakMap();
    /* The temporary link triggerExternal clicks after the shell
     * confirms an external scheme: its click is synthetic, so without
     * this mark the external-scheme plan below would block the very
     * navigation the user just confirmed. Only this patch adds an
     * element here, and it is removed right after the click. */
    var externalTriggerLinks = new NativeWeakSet();
    var XLINK = 'http://www.w3.org/1999/xlink';

    function linkHref(el) {
      if (callFn(hasAttr, el, 'href')) return callFn(getAttr, el, 'href');
      var namespace = namespaceOf(el);
      if (namespace === 'http://www.w3.org/2000/svg' ||
          namespace === 'http://www.w3.org/1998/Math/MathML') {
        return nativeGetAttributeNS
          ? callFn(nativeGetAttributeNS, el, XLINK, 'href') : null;
      }
      return null;
    }

    /* A link inside a closed shadow tree is not on the composed path
     * seen from outside it. Open shadow trees are on the path. A
     * closed tree the page creates through attachShadow is recorded
     * against its host below, so the element a click lands on inside
     * it can still be found and planned; a closed tree the parser
     * creates from declarative shadow DOM is never handed to script
     * and cannot be recorded, so its markup stands neutralised by
     * the rewriting instead - target _self, no download attribute,
     * an unknown-scheme or data: destination javascript:void(0)
     * (vendor/scramjet/UPSTREAM.md) - and a modifier or middle
     * click no planning can reach is swallowed in onLinkCapture. */
    function findLink(path) {
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (!n || nodeTypeOf(n) !== 1) continue;
        var tag = localNameOf(n);
        var namespace = namespaceOf(n);
        var html = namespace === 'http://www.w3.org/1999/xhtml';
        var svg = namespace === 'http://www.w3.org/2000/svg';
        var mathml = namespace === 'http://www.w3.org/1998/Math/MathML';
        /* A MathML href is a link on any MathML element, not
         * only an a: Firefox activates an mi / mtext href as a
         * link (a modifier or middle click opens a new context
         * there, an external scheme hands off), so it is planned
         * as one here - a plain self click still stands native
         * under planLink, as an a link's does. Chromium does not
         * activate a MathML href at all, so a planned form there
         * (a modifier click opening a shell tab) stands where
         * the browser would do nothing. */
        if (((tag === 'a' || tag === 'area') && html ||
             tag === 'a' && svg || mathml) &&
            linkHref(n) !== null) return n;
      }
      return null;
    }

    /* Closed shadow roots by host, recorded as the page creates
     * them. The root itself is never returned to the page: it is
     * only read here to find the element a click or a submission
     * came from, which the composed path hides. */
    var closedShadowRoots = new NativeWeakMap();
    /* Shadow roots as the page creates them, open and closed
     * alike, handed to the sections that watch a tree the
     * document observer cannot see into (the embed / object
     * load below): the watcher stands before the page holds
     * the root, so an element inserted into it at once is
     * seen, and a permission element put in a closed tree
     * is taken off as one in an open tree is. A declarative
     * closed tree cannot be recorded, and its markup stands
     * rewritten already. */
    var shadowWatchers = [];
    function noteShadowRoot(root) {
      listForEach(shadowWatchers, function (watch) {
        try { watch(root); } catch (err) { /* the scan stands */ }
      });
    }
    /* A permission element - camera, microphone, geolocation,
     * usermedia - standing in a proxied document takes the
     * browser's grant for the proxy origin on a click, and an
     * autolocate geolocation with no interaction at all,
     * around the shell prompt every powerful-feature request
     * is gated by below. The tab frame's allow delegation
     * cannot name the element apart from the native API the
     * prompt allows, so the element itself never stands: the
     * rewriting replaces it with a comment in markup, and
     * one a script creates or inserts is taken off
     * synchronously as the insertion route returns, before
     * the inserting task can click it or name autolocate on
     * it, the observer in the embed / object section below
     * standing as the backstop for a route the insertion
     * wrappers do not reach. The price is the element's own
     * UI: a site offering one falls back to the API route,
     * and a created element is removed from its tree
     * instead of standing where the page put it. */
    var PERMISSION_ELEMENTS = {
      camera: true, microphone: true, geolocation: true,
      usermedia: true
    };
    function isPermissionElement(node) {
      return !!node && nodeTypeOf(node) === 1 &&
        !!PERMISSION_ELEMENTS[localNameOf(node)] &&
        namespaceOf(node) === 'http://www.w3.org/1999/xhtml';
    }
    install(function recordClosedShadowRoots() {
      var proto = o.Element && o.Element.prototype;
      if (!proto || typeof proto.attachShadow !== 'function') return;
      var nativeAttachShadow = proto.attachShadow;
      var wrapper = function (init) {
        /* The init dictionary is snapshotted in the form the native
         * conversion reads, so the mode recorded is the mode the
         * native call creates. */
        var snapshot = plainDictionary(init,
          ['mode', 'delegatesFocus', 'slotAssignment', 'clonable',
           'serializable']);
        var root = callFn(nativeAttachShadow, this, snapshot);
        try {
          if (snapshot && typeof snapshot === 'object' &&
              NativeString(snapshot.mode) === 'closed') {
            stateSet(closedShadowRoots, this, root);
            noteShadowRoot(root);
          } else if (snapshot && typeof snapshot === 'object' &&
              NativeString(snapshot.mode) === 'open') {
            noteShadowRoot(root);
          }
        } catch (err) { /* the root stands, unrecorded */ }
        return root;
      };
      try {
        objectDefineProperty(wrapper, 'name',
          { value: nativeAttachShadow.name, configurable: true });
        objectDefineProperty(wrapper, 'length',
          { value: nativeAttachShadow.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      try {
        proto.attachShadow = wrapper;
        if (proto.attachShadow !== wrapper) throw new NativeError('not installed');
      } catch (err) {
        try {
          objectDefineProperty(proto, 'attachShadow', {
            value: wrapper, writable: true, configurable: true
          });
        } catch (ignore) { /* closed trees stay unrecorded */ }
      }
    });

    /* The chain of elements inside a recorded closed tree that an
     * event came from, deepest first, or null. A click with
     * coordinates is located by point; one without (keyboard
     * activation, a submission) by the tree's focused element. A
     * nested closed tree is entered the same way. */
    function closedChainFrom(root, ev, depth) {
      if (!root || depth > 16) return null;
      var candidate;
      try {
        var pointX = ev ? clientXOf(ev) : 0;
        var pointY = ev ? clientYOf(ev) : 0;
        if (ev && (pointX || pointY)) {
          candidate = elementFromPointOf(root, pointX, pointY);
        } else {
          candidate = activeElementOf(root);
        }
      } catch (err) {
        return null;
      }
      if (!candidate) return null;
      var nested = null;
      try { nested = stateGet(closedShadowRoots, candidate); } catch (err) { /* ignore */ }
      if (nested) {
        var inner = closedChainFrom(nested, ev, depth + 1);
        if (inner) return listConcat(inner, [candidate]);
      }
      var chain = [];
      var node = candidate;
      while (node && node !== root) {
        pushItem(chain, node);
        node = parentNodeOf(node);
      }
      return chain.length ? chain : null;
    }
    function closedShadowChain(ev, path) {
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (!n || nodeTypeOf(n) !== 1) continue;
        var root = null;
        try { root = stateGet(closedShadowRoots, n); } catch (err) { /* ignore */ }
        if (!root) continue;
        var chain = closedChainFrom(root, ev, 0);
        if (chain) return chain;
      }
      return null;
    }

    // The real URL of this document, decoded from the proxied location.
    function currentRealUrl() {
      try {
        return decodeProxied(getLocation(o).href) || new NativeURL(documentBaseURI());
      } catch (err) {
        return null;
      }
    }


    /* An image address the browser itself fetches outside the page's
     * own requests - a notification icon / badge / image, media
     * session artwork. Such a fetch does not go through the service
     * worker: handed a real address, the browser requests it
     * directly, outside the proxy; handed a relative or proxied
     * address, it resolves it against the proxy origin and requests
     * the real path and query in plain form there, which the server
     * does not hold either. So the image is fetched here, through
     * the proxy as the page's own fetch is, and handed over as a
     * data: address, which fetches nothing and outlives the page
     * (a blob: address would die with it, and a notification can
     * outlive its page). The price is the whole image in memory,
     * base64 and all, as with an embed/object load. A data: address
     * the page gave stands; a blob: address is put on the proxy
     * origin, where the browser holds it (the vendor createObjectURL
     * names the real origin). An address in proxied form is read
     * back to the real one it names. Anything else - another scheme,
     * an address that does not resolve, a fetch that fails - is
     * dropped (null) rather than handed over to be fetched as
     * written. Concurrent requests for one address share the
     * fetch in flight; nothing is held past it, so a page
     * naming many images does not accumulate their data:
     * forms for the document's life, and an image that
     * changes at its address is read as it now stands. The
     * price is a refetch where artwork or an icon is set
     * again, which the browser's own cache ordinarily
     * answers. */
    /* A blob address in the form the browser holds it, on the
     * app origin: the vendor createObjectURL names the real
     * origin, and in an about: document - whose judged origin
     * is 'null' - it names 'null', a form that loads nothing
     * and does not parse as a URL inside the blob: either. The
     * pathname is the blob's identity either way; only the
     * origin it stands on changes. Null when the address is
     * not of that form. */
    function nativeBlobAddress(address) {
      var match = regexpExec(/^blob:(?:https?:\/\/[^/]+|null)(\/.*)$/, address);
      if (!match) return null;
      var origin = getLocation(o).origin;
      if (!origin || origin === 'null') origin = appOrigin;
      return origin ? 'blob:' + origin + match[1] : null;
    }
    var browserImageInFlight = objectCreate(null);
    /* The real http(s) address a value names, or null. */
    function realImageUrl(value) {
      try {
        var app = new NativeURL(value, getLocation(o).href);
        if (framePrefix && app.origin === getLocation(o).origin &&
            indexOfOf(app.pathname, framePrefix) === 0) {
          var decoded = decodeProxied(app.href);
          if (decoded) return decoded.href;
        }
      } catch (err) { /* judged against the real base below */ }
      return toAbsolute(value);
    }
    /* A value the browser may fetch as it stands, with no fetch of
     * ours: a data: address, or a blob: address on the proxy
     * origin. Undefined when the image must be fetched first, null
     * when it must be dropped. */
    function immediateBrowserImage(value) {
      var scheme = schemeOf(value);
      if (scheme === 'data:') return value;
      if (scheme === 'blob:') {
        /* Only this site's blob stands: every blob is held on
         * the proxy origin, so one naming another site would
         * hand that site's image to the browser to fetch. */
        var here = currentRealUrl();
        if (!here || blobEmbeddedOrigin(value) !== here.origin) {
          return null;
        }
        return nativeBlobAddress(value);
      }
      return undefined;
    }
    function browserImageUrl(value) {
      if (value == null || value === '') return promiseResolve(null);
      var text = NativeString(value);
      var immediate = immediateBrowserImage(text);
      if (immediate !== undefined) return promiseResolve(immediate);
      var real = realImageUrl(text);
      if (!real) return promiseResolve(null);
      if (browserImageInFlight[real]) return browserImageInFlight[real];
      var fetched;
      try {
        /* credentials include, as an <img> load of the same
       * address carries the site's cookies cross-origin too;
       * a sandbox-opaque document's fetch is judged by the
       * vendor cookie layer and carries none. */
      fetched = internalFetch(real, { credentials: 'include' });
      } catch (err) {
        return promiseResolve(null);
      }
      var resolved = promiseThen(promiseThen(promiseResolve(fetched),
        function (response) {
        if (!response || !response.ok) return null;
        var essence = stringToLowerCase(stringTrim(stringSplit(NativeString(
          stateGet(response.headers, 'content-type') || ''), ';')[0]));
        return promiseThen(response.blob(), function (blob) {
          var typed = !blob.type && essence
            ? new NativeBlob([blob], { type: essence }) : blob;
          return new NativePromise(function (resolve) {
            var reader = new NativeFileReader();
            reader.onload = function () {
              resolve(typeof reader.result === 'string'
                ? reader.result : null);
            };
            reader.onerror = function () { resolve(null); };
            try {
              reader.readAsDataURL(typed);
            } catch (err) {
              resolve(null);
            }
          });
        });
        }), null, function () { return null; });
      var entry = promiseThen(resolved, function (dataUrl) {
        if (browserImageInFlight[real] === entry) {
          delete browserImageInFlight[real];
        }
        return dataUrl;
      });
      browserImageInFlight[real] = entry;
      return entry;
    }
    /* Notification options as the native call may see them: the tag
     * namespaced by the site's origin, so two sites sharing the
     * proxy origin do not replace each other's notifications (an
     * empty tag stays empty: namespacing it would make every
     * untagged notification replace the last), and the image
     * addresses resolved to data: form (browserImageUrl). The
     * page's own object is not touched. */
    function namespaceNotificationTag(options) {
      var opts = {};
      listForEach(objectKeys(options || {}), function (key) {
        opts[key] = options[key];
      });
      var here = currentRealUrl();
      if (here && typeof opts.tag === 'string' && opts.tag) {
        opts.tag = here.origin + '\n' + opts.tag;
      }
      return opts;
    }
    /* A notification string member as a string, in the form
     * the native conversion reads it: a symbol, or a value
     * whose conversion throws, is the TypeError the native
     * call raises, not a dropped image. Null and undefined
     * stand as they are: the drop below is their price,
     * already paid. */
    function notificationStringText(value) {
      if (value == null) return value;
      if (typeof value === 'symbol') {
        throw new NativeTypeError(
          'Failed to convert value to a string.');
      }
      return NativeString(value);
    }
    function resolveNotificationOptions(options) {
      var opts = namespaceNotificationTag(options);
      listForEach(['icon', 'badge', 'image'], function (key) {
        if (key in opts) opts[key] = notificationStringText(opts[key]);
      });
      var jobs = listMap(['icon', 'badge', 'image'], function (key) {
        if (!(key in opts)) return null;
        return promiseThen(browserImageUrl(opts[key]), function (url) {
          if (url == null) delete opts[key];
          else opts[key] = url;
        });
      });
      /* An action's icon is fetched by the browser as written,
       * like the top-level images: the same data: form, dropped
       * when it cannot be fetched that way. The entries are
       * copied, so the page's own list stands unchanged. */
      if (arrayIsArray(opts.actions)) {
        opts.actions = listMap(opts.actions, function (action) {
          if (!action || typeof action !== 'object') return action;
          var copy = {};
          listForEach(objectKeys(action), function (key) {
            copy[key] = action[key];
          });
          return copy;
        });
        listForEach(opts.actions, function (action) {
          if (!action || typeof action !== 'object' ||
              !('icon' in action)) return;
          action.icon = notificationStringText(action.icon);
          pushItem(jobs, promiseThen(browserImageUrl(action.icon),
            function (url) {
            if (url == null) delete action.icon;
            else action.icon = url;
          }));
        });
      }
      return promiseThen(promiseAll(jobs), function () { return opts; });
    }

    function modifierMode(ev, isAux) {
      if (isAux) return ev.button === 1 ? 'bg' : null;
      if (ev.button !== 0 || ev.altKey) return null;
      if (ev.shiftKey) return 'fg';
      if (ev.ctrlKey || ev.metaKey) return 'bg';
      return null;
    }

    /* ping targets are notified when the navigation is handled here,
     * since the browser's own ping only fires with its default action. */
    function sendPings(link) {
      var ping = (typeof pingValues !== 'undefined' && stateGet(pingValues, link)) ||
        callFn(getAttr, link, 'ping');
      if (!ping) return;
      listForEach(stringSplit(ping, /\s+/), function (raw) {
        var url = raw && toAbsolute(raw);
        if (!url) return;
        try {
          if (typeof nativeSendBeacon === 'function') {
            callFn(nativeSendBeacon, nativeNavigator, url);
          }
        } catch (err) { /* ignore */ }
      });
    }

    /* Plans whose dispatch is still in flight, by holder element. While
     * a plan is in flight the holder's href and target are neutralized,
     * so a synchronous re-click of the same link from a handler, and a
     * settle re-plan while a later click's neutralization is still up,
     * read the values captured before neutralizing (the override)
     * instead of the neutral ones. A href or target the page changed
     * in the meantime no longer matches the neutral value and is read
     * as the page left it. */
    var NEUTRAL_HREF = 'javascript:void(0)';
    var activeLinkPlans = new NativeWeakMap();
    function trackLinkPlan(plan) {
      var list = stateGet(activeLinkPlans, plan.holder);
      if (!list) {
        list = [];
        stateSet(activeLinkPlans, plan.holder, list);
      }
      pushItem(list, plan);
    }
    function untrackLinkPlan(plan) {
      var list = stateGet(activeLinkPlans, plan.holder);
      if (!list) return;
      var i = indexOfOf(list, plan);
      if (i !== -1) listSplice(list, i, 1);
      if (!list.length) stateDelete(activeLinkPlans, plan.holder);
    }
    function neutralOverride(holder) {
      var list = stateGet(activeLinkPlans, holder);
      if (!list || !list.length) return null;
      if (callFn(getAttr, holder, 'href') !== NEUTRAL_HREF) return null;
      var captured = list[list.length - 1].captured;
      return {
        holder: holder,
        href: captured.href,
        target: callFn(getAttr, holder, 'target') === '_self'
          ? captured.target
          : elementTarget(holder, 'target')
      };
    }

    function planLink(ev, isAux, path, override) {
      /* Only the middle button is a link activation; right click and the
       * back / forward buttons must not produce a plan. */
      if (isAux && ev.button !== 1) return null;
      var eventPath = path || callFn(nativeEventComposedPath, ev);
      var link = findLink(eventPath);
      if (!link) {
        var closedChain = closedShadowChain(ev, eventPath);
        if (closedChain) link = findLink(closedChain);
      }
      if (!link) return null;
      if (stateHas(externalTriggerLinks, link)) return null;
      var overridden = override && override.holder === link;
      var rawHref = overridden ? override.href : (linkHref(link) || '');
      var linkTarget = overridden ? override.target : elementTarget(link, 'target');
      var scheme = schemeOf(rawHref);
      /* data: / blob: / about: documents are not proxied pages; letting
       * the native click run would put an unpatched document in the
       * tab. A plain click on a data: / blob: link with a download
       * attribute is a download: it is planned here and fetched
       * through the proxy at settle time (startDownload), because the
       * browser's own download request for the rewritten URL bypasses
       * the service worker and reaches the server, which has no such
       * file. A modifier or middle click, and a link without the
       * attribute, stay blocked. */
      if (scheme === 'data:' || scheme === 'blob:' || scheme === 'about:') {
        /* A modifier or middle click names a new tab, and no tab
         * can show a blob: / data: document here, so on a download
         * link it saves the file as a plain click does instead of
         * doing nothing. */
        if ((scheme === 'data:' || scheme === 'blob:') &&
            callFn(hasAttr, link, 'download') &&
            sandboxAllows('allow-downloads')) {
          return {
            holder: link, attr: 'target', mode: 'download',
            href: rawHref, url: null,
            filename: NativeString(callFn(getAttr, link, 'download') || ''),
            source: ev.isTrusted ? 'link' : 'script'
          };
        }
        return { holder: link, attr: 'target', mode: 'blocked', reason: 'scheme', url: null, source: 'link' };
      }
      /* A javascript: link runs natively in this frame. With a
       * target naming another context (or a modifier click, which
       * names a new tab) the browser would open a real page for it
       * instead, so that form is planned and swallowed; the script
       * does not run, as it does not run in a new tab either. */
      if (scheme === 'javascript:') {
        if (modifierMode(ev, isAux) ||
            parseTarget(linkTarget).kind !== 'self') {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'javascript-target', url: null, source: ev.isTrusted ? 'link' : 'script' };
        }
        return null;
      }
      if (scheme && scheme !== 'http:' && scheme !== 'https:') {
        /* An external scheme: only a trusted click reaches it, a
         * known scheme natively, an unknown one after the shell
         * confirms it. The href handed on is the parsed form, as
         * the URL parser reads the attribute. */
        if (!ev.isTrusted) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'external', url: null, source: 'script' };
        }
        /* The target is judged as the navigation it names,
         * whatever the scheme: a modifier click and _blank are
         * pop-ups, and _top, _parent and a named target stand
         * or fall by resolveMode, as an http(s) link's do, so
         * allow-popups alone does not carry a _top hand-off
         * past a missing top-navigation token and that token
         * alone does not carry a pop-up form. The hand-off
         * itself stands under the custom-protocols
         * restriction besides, a self target included. */
        var externalTarget = parseTarget(linkTarget);
        var externalModifier = modifierMode(ev, isAux);
        if (!sandboxCustomProtocolAllowed(ev.isTrusted) ||
            ((externalModifier ||
              externalTarget.kind === 'blank') &&
             !sandboxPopupAllowed()) ||
            (!externalModifier &&
             externalTarget.kind !== 'self' &&
             externalTarget.kind !== 'blank' &&
             resolveMode(externalTarget, false, true) ===
               'blocked')) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'sandbox', url: null, source: 'link' };
        }
        if (KNOWN_EXTERNAL_SCHEMES[scheme]) return null;
        var externalHref = null;
        try {
          externalHref = new NativeURL(NativeString(rawHref), 'http://scheme.invalid/').href;
        } catch (err) { /* unparseable: blocked below */ }
        if (!externalHref || externalHref.length > 8192) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'external', url: null, source: 'link' };
        }
        return {
          holder: link, attr: 'target', mode: 'external',
          scheme: scheme, href: externalHref, url: null, source: 'link'
        };
      }
      /* Resolve the attribute against the real base: the href property
       * is not hooked inside shadow trees. An absolute http(s) attribute
       * is already the real URL. */
      var url = toAbsolute(regexpTest(/^https?:\/\//i, stringTrim(rawHref)) ? stringTrim(rawHref) : rawHref);
      if (!url) return null;
      /* A download attribute, same-origin or cross-origin, is planned
       * and fetched through the proxy (startDownload), target
       * included: left native, the browser's download request for the
       * rewritten URL bypasses the service worker, reaches the server
       * as a plain request for a proxied path, and is cancelled on its
       * 404 - and because the rewritten address is same-origin with
       * the proxy, a cross-origin download attribute takes effect
       * there instead of being ignored as it would be on the real
       * site, so it cancels silently rather than navigating. Fetching
       * it here is what the attribute asked for; the price is that a
       * cross-origin download link no longer navigates as it would in
       * a browser. */
      if (callFn(hasAttr, link, 'download') && !modifierMode(ev, isAux)) {
        if (!sandboxAllows('allow-downloads')) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'sandbox', url: null, source: ev.isTrusted ? 'link' : 'script' };
        }
        return {
          holder: link, attr: 'target', mode: 'download',
          href: url, url: url,
          filename: NativeString(callFn(getAttr, link, 'download') || ''),
          source: ev.isTrusted ? 'link' : 'script'
        };
      }
      var flags = relFlags(link);
      // A fragment-only change is a same-document navigation. It is handled
      // here because the native click would reload the proxied document.
      try {
        var cur = currentRealUrl();
        var next = new NativeURL(url);
        if (cur && next.hash && sameDocument(cur, next) &&
            !modifierMode(ev, isAux)) {
          var t0 = parseTarget(linkTarget);
          if (t0.kind === 'self') {
            return { holder: link, attr: 'target', mode: 'fragment', hash: next.hash, url: url, source: ev.isTrusted ? 'link' : 'script' };
          }
        }
      } catch (err) { /* ignore */ }

      var mode = modifierMode(ev, isAux);
      if (mode) {
        var modifierPlanMode = !shell ? 'self'
          : (opaqueNavigation() || !sandboxPopupAllowed() ? 'blocked' : mode);
        var modifierTarget = parseTarget(linkTarget);
        return {
          holder: link,
          attr: 'target',
          mode: modifierPlanMode,
          reason: modifierPlanMode === 'blocked' ? blockedReason() : null,
          name: modifierTarget.kind === 'named' ? modifierTarget.name : null,
          url: url,
          noopener: flags.noopener,
          noreferrer: flags.noreferrer,
          source: ev.isTrusted ? 'link' : 'script'
        };
      }
      var t = parseTarget(linkTarget);
      if (t.kind === 'self') {
        /* A self navigation whose cookies or headers a native
         * click would misjudge is planned rather than left
         * native: the rewritten href alone does not say the
         * destination is a subframe, so a third-party frame's
         * self navigation, and a same-site frame's navigation
         * to another site, would be judged as a top-level
         * navigation (the Lax set cross-site, the full set
         * third-party) where a browser sends a subframe's
         * SameSite=None set; an about: document's would name
         * no referrer and its embedder's origin nowhere, and
         * a sandbox-opaque document's would carry no cookies
         * where a browser sends that same set with an Origin
         * of "null". navigateWindow marks the destination a
         * subframe and names this document as the referrer
         * source. A same-site subframe navigation to its own
         * site and a plain top document's stand native: both
         * are judged as a browser judges them already. */
        /* A noreferrer self link is planned for its Referer
         * alone: left native, the rewritten href names no
         * policy and the Referer a browser suppresses is sent. */
        var selfPlanned = flags.noreferrer || sandboxOpaqueDocument() ||
          (!isTabTop() && (cookieThirdParty || boot.aboutDocument ||
            !cookieTopOrigin ||
            cookieSiteOf(new NativeURL(cookieTopOrigin)) !==
              cookieSiteOf(new NativeURL(url))));
        if (selfPlanned) {
          return {
            holder: link, attr: 'target', mode: 'self', url: url,
            noreferrer: flags.noreferrer,
            source: ev.isTrusted ? 'link' : 'script'
          };
        }
        return null;
      }
      var targetMode = resolveMode(t, flags.noopener, ev.isTrusted);
      return {
        holder: link,
        attr: 'target',
        mode: targetMode,
        reason: targetMode === 'blocked' ? blockedReason() : null,
        name: t.name,
        url: url,
        noopener: flags.noopener,
        noreferrer: flags.noreferrer,
        source: ev.isTrusted ? 'link' : 'script'
      };
    }

    /* Hands a confirmed external-scheme URL to the browser through a
     * temporary link. The href is set natively, so no rewriting
     * touches the scheme the shell confirmed. */
    function triggerExternal(href) {
      try {
        var a = createElement('a');
        if (nativeSetAttr) nativeSetAttr(a, 'href', href);
        else callFn(setAttr, a, 'href', href);
        stateAdd(externalTriggerLinks, a);
        callFn(nativeAppendChildFn,
          documentBodyOf() || documentElementOf(), a);
        a.click();
        removeNode(a);
        stateDelete(externalTriggerLinks, a);
      } catch (err) { /* the handler does not run */ }
    }

    /* The capture plan only neutralizes the href and target so the
     * browser cannot open a real window or leave the proxy; the
     * decision is re-planned when the settle timer runs, after the
     * whole dispatch, from the element as the page's handlers left it.
     * Settling on a timer rather than in the window bubble listener is
     * what lets a page handler on the window itself still cancel the
     * click with preventDefault: this patch's listeners were registered
     * before the page's, so a bubble-phase settle would already have
     * navigated before such a handler ran. The native default action
     * is stopped by the cancel check on the link, or kept harmless by
     * the neutralized attributes when propagation stops before it. */
    function settleLink(ev) {
      var plan = stateGet(pending, ev);
      if (!plan) return;
      stateDelete(pending, ev);
      untrackLinkPlan(plan);
      /* The page cancelled the click: no tab, no navigation, exactly as
       * a cancelled submit is respected. pagePrevented is a tracked
       * preventDefault call; a defaultPrevented this patch did not set
       * itself is a cancellation the wrapper could not see (an inline
       * handler's `return false` before the cancel check ran). */
      if (plan.removeCancelCheck) plan.removeCancelCheck();
      if (plan.pagePrevented || (ev.defaultPrevented && !plan.selfPrevented)) {
        plan.restore();
        return;
      }
      /* Restore first so the re-plan reads the href and target as the
       * page left them, not the neutralized values. A later click of
       * the same link may still be holding its own neutralization up;
       * the override then supplies the captured values. */
      plan.restore();
      var fresh = null;
      try {
        /* The path captured with the plan: by the time the timer settles
         * an event whose propagation was stopped, composedPath() is empty. */
        fresh = planLink(ev, ev.type === 'auxclick', plan.path, neutralOverride(plan.holder));
      } catch (err) { /* ignore */ }
      if (!fresh) return; // the page changed the link into a plain one
      executeLinkPlan(fresh, ev);
    }

    /* A settled link plan, performed. ev is the click for a connected
     * link and a plain stand-in for a detached element's click()
     * below, whose dispatch never reaches the window listeners. */
    function executeLinkPlan(fresh, ev) {
      if (fresh.mode === 'download') {
        sendPings(fresh.holder);
        startDownload(fresh, ev.isTrusted);
        return;
      }
      if (fresh.mode === 'self') {
        sendPings(fresh.holder);
        if (fresh.url) {
          navigateWindow(o, fresh.url,
            fresh.noreferrer ? 'no-referrer' : null);
        }
        return;
      }
      ev.preventDefault();
      if (fresh.mode === 'blocked') {
        /* A link an opaque-origin document may not open fails
         * visibly instead of silently: the shell names the site. */
        if (fresh.reason === 'opaque') {
          notifyShell('opaque-navigation-blocked');
        }
        return;
      }
      if (fresh.mode === 'external') {
        confirmShellAction('external-scheme', { scheme: fresh.scheme },
          function (allowed) {
            if (allowed) triggerExternal(fresh.href);
          });
        return;
      }
      sendPings(fresh.holder);
      if (fresh.mode === 'fragment') {
        try { if (bootSetHash) bootSetHash(o, fresh.hash); } catch (err) { /* ignore */ }
        try {
          var id = nativeDecodeURIComponent(sliceOf(fresh.hash, 1));
          var el = callFn(nativeGetElementById, patchDocument, id) ||
            queryAll(patchDocument,
              '[name="' + stringReplace(id, /"/g, '') + '"]')[0];
          if (el) el.scrollIntoView();
        } catch (err) { /* ignore */ }
        return;
      }
      runPlan(fresh);
    }

    /* A download click, settled: fetch the resource through the proxy
     * (the page's own fetch, which Scramjet routes through the service
     * worker as it routes the page's other requests) and hand the blob
     * to the shell to save. The browser's own download of the rewritten
     * URL cannot be used: a download request (destination "") does not
     * fire the service worker's fetch event in Chromium, so it reaches
     * the server as a plain request for the proxied path and is
     * cancelled on the 404 - for blob: / data: hrefs as for http(s).
     * The price is that the whole file is held in memory as a blob
     * before saving starts, with no download progress or resume while
     * it is fetched. The shell is told only once the file is in hand
     * (saveDownload), so a failed fetch is reported as a failure and
     * never recorded or announced as a started download. A download
     * the page started by itself (a synthetic click, the usual export
     * button) is saved, recorded and announced the same way, within
     * the shell's per-tab rate limit for script-started downloads:
     * past it the shell refuses the save and warns, and this fetch
     * has already happened - the bound is on files saved, not on
     * requests a page could make anyway. */
    /* The one download file-name disposition, kept in step with
     * the definition in common/settings/store.js (the recorded
     * name, which container/bridge-proxy.js also reads for the
     * name saved and announced), so the name chosen here is the
     * name saved and recorded: control, bidi-override,
     * zero-width and unpaired-surrogate characters go, path
     * separators and the characters Windows forbids in a file
     * name become '_', surrounding space and trailing dots go,
     * leading dots go (a space they leave first becomes '_'), a
     * Windows device name gains a '_' on its stem - spaces or
     * dots between the stem and the extension do not save it,
     * and a cut that leaves a device name gains one too - a
     * name of nothing but dots is no name, and the 255-byte
     * UTF-8 cap (the file-name limit the saving browser
     * applies, past which it saves under a fallback name)
     * keeps the extension and never splits a grapheme cluster.
     * '' means no usable name; the next source is tried, and the
     * shell's 'Download' stands last. */
    var filenameSegmenter = SegmenterCtor
      ? reflectConstruct(SegmenterCtor,
          [undefined, { granularity: 'grapheme' }])
      : null;
    function utf8ByteLength(text) {
      var bytes = 0;
      for (var i = 0; i < text.length; i++) {
        var code = stringCharCodeAt(text, i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff) {
          bytes += 4;
          i++;
        } else bytes += 3;
      }
      return bytes;
    }
    function cleanDownloadFilename(filename) {
      var text = typeof filename === 'string' ? filename : '';
      var kept = '';
      for (var i = 0; i < text.length; i++) {
        var code = stringCharCodeAt(text, i);
        if (code >= 0xd800 && code <= 0xdbff) {
          var next = i + 1 < text.length
            ? stringCharCodeAt(text, i + 1) : 0;
          if (next >= 0xdc00 && next <= 0xdfff) {
            /* A tag character (U+E0001, U+E0020-U+E007F) goes,
             * as in common/text.js stripControlBidi, whose set
             * this is; any other pair stands. */
            if (!(code === 0xdb40 &&
                (next === 0xdc01 ||
                 (next >= 0xdc20 && next <= 0xdc7f)))) {
              kept += sliceOf(text, i, i + 2);
            }
            i++;
          }
          continue;
        }
        if (code >= 0xdc00 && code <= 0xdfff) continue;
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
            code === 0x00ad || code === 0x061c || code === 0x180e ||
            code === 0x200b || code === 0x200e || code === 0x200f ||
            (code >= 0x2028 && code <= 0x202e) ||
            (code >= 0x2060 && code <= 0x2064) ||
            (code >= 0x2066 && code <= 0x206f) ||
            (code >= 0xfff9 && code <= 0xfffb) || code === 0xfeff) {
          continue;
        }
        kept += stringCharAt(text, i);
      }
      text = stringReplace(stringReplace(stringReplace(stringReplace(stringTrim(stringReplace(kept, /[/\\<>:"|?*]/g, '_')), /[. ]+$/, ''), /^\.+/, ''), /^ /, '_'), /^(con|prn|aux|nul|com[1-9]|lpt[1-9])[. ]*(?=\.|$)/i,
          '$1_');
      if (!text) return '';
      if (utf8ByteLength(text) > 255) {
        var dot = text.lastIndexOf('.');
        var ext = dot > 0 ? sliceOf(text, dot) : '';
        if (utf8ByteLength(ext) >= 255) ext = '';
        var budget = 255 - utf8ByteLength(ext);
        /* The grapheme-safe cut of common/text.js truncate,
         * copied here because this code runs in the page realm;
         * the two stay in step. The cut is first made in
         * characters and then shrunk to the byte budget. */
        var stem = sliceOf(text, 0, text.length - ext.length);
        var cut = mathMin(stem.length, budget);
        if (filenameSegmenter && cut < stem.length) {
          var part = filenameSegmenter.segment(sliceOf(stem, 0, cut + 2))
            .containing(cut - 1);
          var end = part.index + part.segment.length;
          cut = end <= cut ? end : part.index;
        } else if (cut < stem.length) {
          var last = stringCharCodeAt(stem, cut - 1);
          if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
        }
        stem = sliceOf(stem, 0, cut);
        while (stem && utf8ByteLength(stem) > budget) {
          stem = sliceOf(stem, 0, -1);
          var tail = stringCharCodeAt(stem, stem.length - 1);
          if (tail >= 0xd800 && tail <= 0xdbff) {
            stem = sliceOf(stem, 0, -1);
          }
        }
        stem = stringReplace(stem, /[. ]+$/, '');
        if (!stem) return '';
        stem = stringReplace(stem, /^(con|prn|aux|nul|com[1-9]|lpt[1-9])[. ]*$/i, '$1_');
        if (utf8ByteLength(stem) > budget) {
          stem = sliceOf(stem, 0, -2);
        }
        text = stem + ext;
      }
      return text;
    }
    /* A plain filename carrying raw non-ASCII bytes - a legacy
     * server writing Shift_JIS (or UTF-8) bytes straight into the
     * header - reaches here as the byte values read as Latin-1
     * characters, sometimes with that string itself UTF-8-encoded
     * and read as Latin-1 a second time on the fetch path. The
     * browser rejects such a name and saves the file under a
     * fallback, so the bytes are read back: one UTF-8 layer is
     * peeled when it leaves control characters behind, a UTF-8
     * reading that stands clean is the name, and bytes that are
     * not UTF-8 are read as Shift_JIS, the legacy encoding such
     * names arrive in. A name that reads none of those ways
     * stands as it arrived. The vendor response-header layer
     * repairs the same form for a navigation download, and the
     * plugin's fetch hook for the recorded name; the three stay
     * in step. */
    function repairRawFilename(value) {
      var i;
      var raw = true;
      for (i = 0; i < value.length; i++) {
        var code = stringCharCodeAt(value, i);
        if (code < 0x20 || code > 0x7e) { raw = false; break; }
      }
      if (raw) return value;
      var bytes = [];
      for (i = 0; i < value.length; i++) {
        if (stringCharCodeAt(value, i) > 0xff) return value;
        pushItem(bytes, stringCharCodeAt(value, i));
      }
      var readAs = function (label, fatal) {
        try {
          return new NativeTextDecoder(label, { fatal: !!fatal })
            .decode(new NativeUint8Array(bytes));
        } catch (err) { return null; }
      };
      var utf8 = readAs('utf-8', true);
      if (utf8 !== null) {
        var peeled = [];
        var control = false;
        for (i = 0; i < utf8.length; i++) {
          var c = stringCharCodeAt(utf8, i);
          if (c > 0xff) { peeled = null; break; }
          if (c >= 0x80 && c <= 0x9f) control = true;
          pushItem(peeled, c);
        }
        if (!control || !peeled) return utf8;
        bytes = peeled;
        utf8 = readAs('utf-8', true);
        if (utf8 !== null) return utf8;
      }
      var sjis = readAs('shift_jis', true);
      return sjis !== null ? sjis : value;
    }
    /* A filename* value: its charset names the encoding of the
     * percent-encoded bytes (UTF-8 in the usual form, Shift_JIS
     * from legacy servers), so the bytes are decoded as that
     * charset rather than as UTF-8 whatever it says. */
    function starFilename(disposition) {
      var star = regexpExec(/filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i, disposition);
      if (!star) return '';
      var encoded = stringReplace(stringTrim(star[2]), /^"|"$/g, '');
      var bytes = [];
      for (var i = 0; i < encoded.length; i++) {
        if (encoded[i] === '%' && regexpTest(/^[0-9a-f]{2}$/i, sliceOf(encoded, i + 1, i + 3))) {
          pushItem(bytes, nativeParseInt(sliceOf(encoded, i + 1, i + 3), 16));
          i += 2;
        } else if (stringCharCodeAt(encoded, i) <= 0xff) {
          pushItem(bytes, stringCharCodeAt(encoded, i));
        } else {
          return '';
        }
      }
      try {
        return new NativeTextDecoder(stringTrim(star[1]) || 'utf-8',
          { fatal: true }).decode(new NativeUint8Array(bytes));
      } catch (err) { return ''; }
    }
    /* The name, from the first source that yields a usable one:
     * the download attribute, the response's filename* (an
     * undecodable one falls through, it does not hide a usable
     * filename beside it), its filename, and the address's last
     * segment. An empty or blank name at any step is no name, so
     * download="" and filename="" alike fall through to the
     * address; an address ending in '/' or carrying only a query
     * yields none, and the shell names it Download. */
    function downloadFilename(plan, response) {
      var name = cleanDownloadFilename(plan.filename);
      if (name) return name;
      var disposition = '';
      try {
        disposition = stateGet(response.headers, 'content-disposition') || '';
      } catch (err) { /* the address below */ }
      name = cleanDownloadFilename(starFilename(disposition));
      if (name) return name;
      var plain = regexpExec(/filename\s*=\s*("[^"]*"|[^;]+)/i, disposition);
      if (plain) {
        name = cleanDownloadFilename(repairRawFilename(
          stringReplace(stringTrim(plain[1]), /^"|"$/g, '')));
        if (name) return name;
      }
      if (plan.url) {
        try {
          var base = listPop(listFilter(stringSplit(new NativeURL(plan.url).pathname, '/'), NativeBoolean)) || '';
          try { base = nativeDecodeURIComponent(base); } catch (err) { /* raw */ }
          name = cleanDownloadFilename(base);
          if (name) return name;
        } catch (err) { /* the shell names it Download */ }
      }
      return '';
    }
    /* A data: download's bytes are already in the address; decoding
     * them here keeps the save off the fetch path entirely. */
    function dataUrlBlob(href) {
      var comma = indexOfOf(href, ',');
      if (comma === -1) throw new NativeError('download failed');
      var meta = sliceOf(href, 5, comma);
      var data = sliceOf(href, comma + 1);
      var base64 = regexpTest(/;base64$/i, meta);
      var type = (base64 ? sliceOf(meta, 0, -7) : meta) || 'text/plain';
      var bytes;
      if (base64) {
        var binary = callFn(nativeAtob, o, stringReplace(data, /\s+/g, ''));
        bytes = new NativeUint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
          bytes[i] = stringCharCodeAt(binary, i);
        }
      } else {
        bytes = new NativeTextEncoder().encode(nativeDecodeURIComponent(data));
      }
      return new NativeBlob([bytes], { type: type });
    }
    function startDownload(plan, trusted) {
      if (!sandboxAllows('allow-downloads')) return;
      var settled = false;
      var fail = function () {
        if (settled) return;
        settled = true;
        stopWatching();
        if (trusted) {
          notifyShell('download-failed', {
            detail: cleanDownloadFilename(plan.filename)
          });
        }
      };
      /* The fetch lives in this document: navigating away or
       * closing the tab while a slow download is still arriving
       * destroys it, and the promise then never settles. The
       * failure is announced as the document goes, instead of
       * the download vanishing without a word. A pagehide into
       * the back/forward cache is not a loss - the document, and
       * its fetch, may come back - so that one stands. */
      var onPageHide = function (ev) {
        if (ev && ev.persisted) return;
        fail();
      };
      var stopWatching = function () {
        try {
          callFn(nativeRemoveEventListener, o, 'pagehide', onPageHide);
        } catch (err) { /* ignore */ }
      };
      try {
        callFn(nativeAddEventListener, o, 'pagehide', onPageHide);
      } catch (err) { /* the fetch's own failure still reports */ }
      if (!shell || typeof shell.saveDownload !== 'function' ||
          typeof capturedFetch !== 'function') {
        fail();
        return;
      }
      var fetched;
      try {
        fetched = regexpTest(/^data:/i, plan.href)
          ? promiseResolve({
              ok: true,
              headers: { get: function () { return null; } },
              blob: function () {
                return promiseResolve(dataUrlBlob(plan.href));
              }
            })
          : internalFetch(plan.href, { credentials: 'include' });
      } catch (err) {
        fail();
        return;
      }
      promiseThen(promiseThen(promiseResolve(fetched),
        function (response) {
        if (!response || !response.ok) throw new NativeError('download failed');
        var filename = downloadFilename(plan, response);
        /* A body that ends short of its declared length is a failed
         * download, not a truncated file saved as if whole. The
         * length is only comparable when no content encoding stands
         * between the wire bytes it counts and the decoded blob. */
        var declared = NativeNumber(stateGet(response.headers, 'content-length'));
        var encoded = stateGet(response.headers, 'content-encoding');
        return promiseThen(response.blob(), function (blob) {
          if (declared > 0 && !encoded && blob.size < declared) {
            throw new NativeError('download failed');
          }
          var saved;
          try {
            saved = callShell('saveDownload', [{
              opener: o, blob: blob, filename: filename,
              url: plan.url || null, trusted: !!trusted
            }]) === true;
          } catch (err) { saved = false; }
          if (!saved) fail();
          else {
            settled = true;
            stopWatching();
          }
        });
        }), null, fail);
    }

    function onLinkCapture(ev) {
      if (o.document !== patchDocument) return;
      if (ev.defaultPrevented) return;
      var plan;
      var path;
      try {
        path = callFn(nativeEventComposedPath, ev);
        var link = findLink(path);
        if (!link) {
          var chain = closedShadowChain(ev, path);
          if (chain) link = findLink(chain);
        }
        /* Before the activation can read it: a ping attribute
         * standing in plain form on the link (see ping below) is
         * taken off here, in the capture phase. */
        if (link) takePing(link);
        var override = link ? neutralOverride(link) : null;
        plan = planLink(ev, ev.type === 'auxclick', path, override);
        if (plan) {
          plan.captured = {
            href: override ? override.href : (linkHref(plan.holder) || ''),
            target: override ? override.target : elementTarget(plan.holder, 'target')
          };
        }
      } catch (err) {
        /* Planning failed: the native activation must not run
         * unplanned, or it opens a real page for the address
         * as it stands. The price is the click itself: a
         * planning failure on an ordinary element swallows
         * that click instead of letting it stand native. */
        try { ev.preventDefault(); } catch (ignore) { /* ignore */ }
        return;
      }
      if (!plan) {
        /* A modifier or middle click names a new browsing
         * context whatever target stands. With no link the
         * planning can reach - a link in a declarative closed
         * tree, whose target the rewriting already stands
         * _self - the native default action would open a real
         * page for the proxied address, so the click is
         * swallowed. The price is that a modifier click there
         * does nothing instead of opening a shell tab, whose
         * address no planning can read. A visible submitter,
         * label or other interactive element keeps its native
         * modifier behaviour: a submitter's submission is
         * planned at the submit event, a label's activation
         * and a control's toggle are this document's own. */
        if (!link && modifierMode(ev, ev.type === 'auxclick')) {
          var seen = chain ? listConcat(chain, path) : path;
          var interactive = listSome(seen, function (n) {
            return n && nodeTypeOf(n) === 1 &&
              indexOfOf(['button', 'input', 'select', 'textarea', 'label',
                'summary', 'video', 'audio'], localNameOf(n)) !== -1;
          });
          if (!interactive) {
            ev.preventDefault();
            return;
          }
        }
        /* A plain click the browser handles: its ping attribute
         * stands only as the encoded stash (see ping below), so
         * send the ping through the proxy here unless the page
         * cancels the click. The check for a ping at all is
         * sendPings' own, at settle time, so a ping a handler
         * sets during the dispatch is sent too. */
        try {
          var plainLink = findLink(path);
          if (plainLink) {
            callFn(nativeSetTimeout, o, function () {
              if (!ev.defaultPrevented) sendPings(plainLink);
            }, 0);
          }
        } catch (err) { /* ignore */ }
        return;
      }
      plan.path = path;
      /* The native default action must not run under the neutralized
       * target if propagation is stopped before the bubble phase; the
       * settle step performs the navigation itself. That makes
       * ev.defaultPrevented useless for telling whether the page itself
       * cancelled the click, so the page's own preventDefault calls are
       * tracked through a wrapper for the rest of the dispatch. */
      var nativePreventDefault = ev.preventDefault;
      try {
        ev.preventDefault = function () {
          plan.pagePrevented = true;
          return callFn(nativePreventDefault, ev);
        };
      } catch (err) { /* a frozen event: cancellation cannot be tracked */ }
      /* An inline handler cancelling with `return false` never calls
       * preventDefault, so the wrapper above cannot see it, and a
       * capture-phase preventDefault of our own would mask it. So our
       * preventDefault is deferred to a listener on the link itself:
       * registered now, it runs after the page's own handlers on the
       * link, where defaultPrevented already reflects a `return false`
       * cancellation. Until then the neutralized target and href keep
       * the native default action harmless if propagation is stopped
       * before the check can run. */
      var cancelCheck = null;
      try {
        cancelCheck = function (ev2) {
          if (ev2 !== ev) return;
          if (ev.defaultPrevented) plan.pagePrevented = true;
          plan.selfPrevented = true;
          callFn(nativePreventDefault, ev);
        };
        /* The native registration, captured at install: an own
         * addEventListener the page put on the holder must not be able
         * to swallow the check. */
        callFn(nativeAddEventListener, plan.holder, ev.type, cancelCheck);
        plan.removeCancelCheck = function () {
          try { callFn(nativeRemoveEventListener, plan.holder, ev.type, cancelCheck); } catch (err) { /* ignore */ }
        };
      } catch (err) {
        cancelCheck = null;
      }
      if (!cancelCheck) {
        plan.selfPrevented = true;
        callFn(nativePreventDefault, ev);
      }
      try {
        var restoreTarget = neutralize(plan.holder, plan.attr);
        var restoreHref = neutralize(plan.holder, 'href', NEUTRAL_HREF);
        plan.restore = function (force) {
          restoreHref(force); restoreTarget(force);
        };
        stateSet(pending, ev, plan);
        trackLinkPlan(plan);
        callFn(nativeSetTimeout, o, function () { settleLink(ev); }, 0);
      } catch (err) {
        /* Neutralizing failed after planning: the native
         * activation must not run unplanned, as a planning
         * failure's must not. The price is the click. */
        try { ev.preventDefault(); } catch (ignore) { /* ignore */ }
      }
    }

    /* The window bubble listener does not settle: the settle timer
     * does, after the dispatch, so the page's own window handlers can
     * still cancel the click. It only ends the neutralization early,
     * so those handlers read the link's real href and target instead
     * of the neutral values. Reaching the window means the event
     * passed the link, so the cancel check has already stopped the
     * native default action and restoring cannot revive it. Handlers
     * between the link and the window still see the neutral values:
     * the neutralization is what keeps the default action harmless
     * when propagation stops before the cancel check. */
    function onLinkBubble(ev) {
      var plan = stateGet(pending, ev);
      if (plan) plan.restore();
    }

    /* ---- forms ---------------------------------------------------------- */
    /* True when the submission URL attribute stands in an unproxied
     * form, so a native submission would resolve it against the
     * shell origin. Such a submission is planned even for a self
     * target, to re-point the attribute at this tab's frame prefix
     * before it runs. */
    function submissionAttrLiteral(form, submitter) {
      if (!nativeGetAttr) return false;
      var holder = submitter && callFn(hasAttr, submitter, 'formaction')
        ? submitter : form;
      var attr = holder === submitter ? 'formaction' : 'action';
      if (!callFn(hasAttr, holder, attr)) return false;
      var underlying = nativeGetAttr(holder, attr);
      if (!underlying) return false;
      return !framePrefix || indexOfOf(underlying, framePrefix) === -1;
    }

    function planForm(form, submitter, trusted) {
      var holder = form;
      var attr = 'target';
      if (submitter && callFn(hasAttr, submitter, 'formtarget')) {
        holder = submitter;
        attr = 'formtarget';
      }
      var method = (submitter && callFn(hasAttr, submitter, 'formmethod')
        ? callFn(getAttr, submitter, 'formmethod')
        : callFn(getAttr, form, 'method')) || 'get';
      method = stringToLowerCase(NativeString(method));
      /* method=dialog closes the dialog; it never navigates. */
      if (method === 'dialog') return null;
      var t = parseTarget(elementTarget(holder, attr));
      var flags = relFlags(form);
      /* A Ctrl / Shift click on the submitter names a new tab for
       * this submission, as it does for a link, whatever target the
       * form states; the click itself was captured below, since the
       * submit event carries no modifiers. */
      var modifier = takeFormModifier(submitter, trusted);
      /* A sandboxed frame without allow-forms submits nothing. */
      if (!sandboxAllows('allow-forms')) {
        return {
          form: form, submitter: submitter || null, holder: holder, attr: attr,
          mode: 'blocked', reason: 'sandbox', name: null, method: method,
          noopener: flags.noopener, noreferrer: flags.noreferrer,
          source: trusted ? 'link' : 'script'
        };
      }
      /* A data: / blob: / about: action would put an unpatched document
       * in the tab; block it whatever the target. */
      var rawAction = submitter && callFn(hasAttr, submitter, 'formaction')
        ? callFn(getAttr, submitter, 'formaction')
        : callFn(getAttr, form, 'action');
      if (rawAction && isBlockedScheme(rawAction)) {
        return {
          form: form, submitter: submitter || null, holder: holder, attr: attr,
          mode: 'blocked', name: null, method: method,
          noopener: flags.noopener, noreferrer: flags.noreferrer,
          source: trusted ? 'link' : 'script'
        };
      }
      /* An external-scheme action reaches another app only from a
       * submission the user made; a script submission to one is
       * blocked. A trusted submission to a known scheme keeps its
       * native behaviour, where the browser or the receiving app
       * shows what happens; an unknown scheme is confirmed with the
       * user through the shell first, as an unknown-scheme link is.
       * That confirmation covers a self submission: a new-context
       * target on an unknown scheme would leave a real page behind
       * the hand-off, so it is blocked instead. The hand-off
       * itself stands under the custom-protocols restriction
       * besides, a self target included, as a link's does. */
      var actionScheme = rawAction ? schemeOf(rawAction) : null;
      if (actionScheme && actionScheme !== 'http:' &&
          actionScheme !== 'https:' && actionScheme !== 'javascript:') {
        if (!trusted) {
          return {
            form: form, submitter: submitter || null, holder: holder, attr: attr,
            mode: 'blocked', name: null, method: method,
            noopener: flags.noopener, noreferrer: flags.noreferrer,
            source: 'script'
          };
        }
        if (!sandboxCustomProtocolAllowed(trusted)) {
          return {
            form: form, submitter: submitter || null, holder: holder,
            attr: attr, mode: 'blocked', reason: 'sandbox',
            name: null, method: method,
            noopener: flags.noopener, noreferrer: flags.noreferrer,
            source: 'link'
          };
        }
        if (!KNOWN_EXTERNAL_SCHEMES[actionScheme]) {
          var externalAction = null;
          try {
            externalAction = new NativeURL(NativeString(rawAction),
              'http://scheme.invalid/').href;
          } catch (err) { /* unparseable: blocked below */ }
          if (!externalAction || externalAction.length > 8192 ||
              t.kind !== 'self' || modifier) {
            return {
              form: form, submitter: submitter || null, holder: holder,
              attr: attr, mode: 'blocked', reason: 'external',
              name: null, method: method,
              noopener: flags.noopener, noreferrer: flags.noreferrer,
              source: 'link'
            };
          }
          return {
            form: form, submitter: submitter || null, holder: holder,
            attr: attr, mode: 'external', scheme: actionScheme,
            name: null, method: method,
            noopener: flags.noopener, noreferrer: flags.noreferrer,
            source: 'link'
          };
        }
      }
      if (!modifier && t.kind === 'self' && method !== 'post') {
        /* A GET submission left native appends the form's fields as a
         * plain query after the proxied action, where they are
         * readable in the request address. It is planned instead and
         * navigated to the built address, whose whole query sits
         * inside the encoded proxied path (handleFormPlan). */
        var getAction = submissionUrl(form, submitter);
        if (getAction && regexpTest(/^https?:\/\//i, getAction)) {
          return {
            form: form, submitter: submitter || null, holder: holder,
            attr: attr, mode: 'self-get', name: null, method: method,
            noopener: flags.noopener, noreferrer: flags.noreferrer,
            source: trusted ? 'link' : 'script'
          };
        }
      }
      /* A self POST in a nested frame is planned, as a self
       * GET is: left native, the rewritten action does not
       * say the destination is a subframe, so a third-party
       * frame's submission carried the full cookie set and a
       * same-site frame's cross-site submission the
       * Lax-Allow-Unsafe set, where a browser sends a
       * subframe's SameSite=None set; an about: document's
       * named no Origin or Referer, and a sandbox-opaque
       * document's carried no cookies. The submission itself
       * stays native, into this frame, with its action
       * re-pointed at the marked address (handleFormPlan).
       * A plain top document's self POST stands native. */
      if (!modifier && t.kind === 'self' && isTabTop() &&
          !sandboxOpaqueDocument() && !boot.aboutDocument &&
          !(submissionAttrLiteral(form, submitter) && submissionUrl(form, submitter))) {
        return null;
      }
      var formMode = modifier
        ? (opaqueNavigation() || !sandboxPopupAllowed() ? 'blocked' : modifier)
        : t.kind === 'self' ? 'self'
        : resolveMode(t, flags.noopener, trusted);
      return {
        form: form,
        submitter: submitter || null,
        holder: holder,
        attr: attr,
        mode: formMode,
        reason: formMode === 'blocked' ? blockedReason() : null,
        name: t.name,
        method: method,
        noopener: flags.noopener,
        noreferrer: flags.noreferrer,
        source: trusted ? 'link' : 'script',
        modifierClick: !!modifier
      };
    }

    /* The click point of an image submitter, for the submission
     * that click causes and no later one: consumed on use and
     * dropped at the end of the task, so a script submission
     * through the same button afterwards reports 0, 0 as a
     * clickless submission does, not a stale point. */
    /* The modifier mode of a trusted click on a submitter, for the
     * submission that click causes: read by every re-plan of that
     * submission (capture, bubble, settle timer) and cleared when
     * the submission is handled or cancelled, with a short expiry
     * behind it so a prevented submission cannot lend its modifier
     * to a later one through the same button. */
    var formModifiers = new NativeWeakMap();
    function takeFormModifier(submitter, trusted) {
      if (!trusted || !submitter) return null;
      var entry = stateGet(formModifiers, submitter);
      if (!entry) return null;
      if (dateNow() - entry.at > 1000) {
        stateDelete(formModifiers, submitter);
        return null;
      }
      return entry.mode;
    }
    function clearFormModifier(submitter) {
      if (submitter) stateDelete(formModifiers, submitter);
    }
    var imageCoords = new NativeWeakMap();
    function takeImageCoords(submitter) {
      var coords = stateGet(imageCoords, submitter) || { x: 0, y: 0 };
      stateDelete(imageCoords, submitter);
      return coords;
    }
    callFn(nativeAddEventListener, o, 'click', function (ev) {
      var path = callFn(nativeEventComposedPath, ev);
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (n && (localNameOf(n) === 'button' ||
            localNameOf(n) === 'input')) {
          var submitType = stringToLowerCase(NativeString(callFn(getAttr, n, 'type') || ''));
          if (submitType === 'submit' || submitType === 'image' ||
              (localNameOf(n) === 'button' && !submitType)) {
            if (ev.isTrusted && ev.button === 0 && !ev.altKey &&
                (ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
              stateSet(formModifiers, n, {
                mode: ev.shiftKey ? 'fg' : 'bg', at: dateNow()
              });
            } else {
              stateDelete(formModifiers, n);
            }
          }
        }
        if (n && localNameOf(n) === 'input' &&
            stringToLowerCase(NativeString(callFn(getAttr, n, 'type') || '')) === 'image') {
          var rect = n.getBoundingClientRect();
          var coords = {
            x: mathMax(0, mathRound(clientXOf(ev) - rect.left)),
            y: mathMax(0, mathRound(clientYOf(ev) - rect.top))
          };
          stateSet(imageCoords, n, coords);
          callFn(nativeSetTimeout, o, function () {
            if (stateGet(imageCoords, n) === coords) stateDelete(imageCoords, n);
          }, 0);
        }
      }
    }, true);

    /* The real http(s) submission URL, or null. form.action is hooked
     * to report the real URL; a submitter's formAction is not — it
     * reports the proxied URL, which must not be proxied again. The
     * formaction attribute itself reads back unrewritten, so resolve
     * that against the real base instead. An empty formaction submits
     * to the document's own URL. */
    function submissionUrl(form, submitter) {
      if (submitter && callFn(hasAttr, submitter, 'formaction')) {
        var raw = callFn(getAttr, submitter, 'formaction');
        if (!raw) {
          var cur = currentRealUrl();
          return cur ? cur.href : documentBaseAbsolute();
        }
        return toAbsolute(raw);
      }
      return toAbsolute(form.action);
    }

    /* The encoding a form submission is written in, when the form
     * names one the document is not already in: the first
     * accept-charset token that names a supported encoding other
     * than UTF-8 (a UTF-16 name stands for UTF-8 in a submission,
     * and UNKNOWN for the document's own). A POST submission is
     * native and the browser encodes it that way itself; a GET
     * submission is built here (buildGetUrl), where
     * URLSearchParams would write UTF-8 whatever the form asked
     * for, so the fields are encoded in the named encoding
     * instead. No accept-charset, or one naming UTF-8, keeps the
     * URLSearchParams path. A document transcoded to UTF-8 by the
     * proxy (a Shift_JIS page, say) submits in UTF-8 either way
     * unless the form names its encoding: the document's own
     * characterSet is UTF-8 here, and that loss stands (README,
     * Known limitations). ISO-2022-JP and the replacement
     * encoding submit in UTF-8 instead: the stateful escape
     * sequences ISO-2022-JP writes cannot be built by the
     * probe encoder below. */
    function formEncoding(form) {
      var attr = callFn(getAttr, form, 'accept-charset');
      if (!attr) return null;
      var tokens = stringSplit(NativeString(attr), /\s+/);
      for (var i = 0; i < tokens.length; i++) {
        if (!tokens[i] || regexpTest(/^unknown$/i, tokens[i])) continue;
        var decoder;
        try { decoder = new NativeTextDecoder(tokens[i]); }
        catch (err) { continue; }
        var label = decoder.encoding;
        if (label === 'utf-8' || indexOfOf(label, 'utf-16') === 0 ||
            label === 'replacement' || label === 'iso-2022-jp') {
          return null;
        }
        return label;
      }
      return null;
    }
    /* An encoder for a legacy encoding, built by reading the
     * platform decoder backwards: every one- and two-byte
     * sequence (and EUC-JP's three-byte 0x8F form) that decodes
     * to a single character names that character's bytes, the
     * shortest and lowest sequence winning, which is the
     * standard mapping where a character has an extension form
     * beside it. TextEncoder writes UTF-8 only, and a table for
     * each encoding is the alternative; probing costs one pass
     * over the sequence space, once per encoding per document,
     * only when a form actually submits in it. GB18030's
     * four-byte form is outside the probe, so a character only
     * that form can write stands as its numeric character
     * reference, and so do the yen sign and overline in
     * Shift_JIS and EUC-JP: the decoder reads 0x5C and 0x7E as
     * backslash and tilde, so probing never learns them. */
    var formEncoders = objectCreate(null);
    function formEncoder(label) {
      if (formEncoders[label]) return formEncoders[label];
      var decoder = new NativeTextDecoder(label, { fatal: true });
      var map = objectCreate(null);
      var probe = function (bytes) {
        var text;
        try { text = decoder.decode(new NativeUint8Array(bytes)); }
        catch (err) { return; }
        if (text.length !== 1 &&
            !(text.length === 2 &&
              stringCharCodeAt(text, 0) >= 0xd800 &&
              stringCharCodeAt(text, 0) <= 0xdbff)) return;
        if (!map[text]) map[text] = bytes;
      };
      var lead;
      for (lead = 0; lead <= 0xff; lead++) probe([lead]);
      /* The two-byte sequences a row at a time: one lead byte
       * with every trail byte, each sequence followed by a
       * newline the decoder cannot take into it, decoded in one
       * pass and split back apart. A piece that is one character
       * names that sequence's bytes; a piece of any other length
       * is a sequence the encoding does not have. A row that does
       * not split back into its sequences is probed one by one. */
      var rowDecoder = new NativeTextDecoder(label);
      var probeRows = function (prefix) {
        /* The row template is built once: every trail byte in
         * place, only the lead byte changing per row, in a typed
         * array the decoder reads as it stands. Building a plain
         * array per row and converting it cost most of the pass. */
        var trails = [];
        for (var trail = 0x40; trail <= 0xff; trail++) {
          if (trail !== 0x7f) pushItem(trails, trail);
        }
        var step = prefix.length + 3;
        var bytes = new NativeUint8Array(trails.length * step);
        listForEach(trails, function (trailByte, i) {
          var at = i * step;
          listForEach(prefix, function (byte) { bytes[at++] = byte; });
          at++; // the lead byte, filled per row below
          bytes[at++] = trailByte;
          bytes[at] = 0x0a;
        });
        for (var rowLead = 0x80; rowLead <= 0xff; rowLead++) {
          for (var i = 0; i < trails.length; i++) {
            bytes[i * step + prefix.length] = rowLead;
          }
          var pieces = stringSplit(rowDecoder.decode(bytes), '\n');
          if (pieces.length !== trails.length + 1) {
            listForEach(trails, function (trailByte) {
              probe(listConcat(prefix, [rowLead, trailByte]));
            });
            continue;
          }
          for (var j = 0; j < trails.length; j++) {
            var piece = pieces[j];
            if (piece === '\ufffd') continue;
            if (piece.length !== 1 &&
                !(piece.length === 2 &&
                  stringCharCodeAt(piece, 0) >= 0xd800 &&
                  stringCharCodeAt(piece, 0) <= 0xdbff)) continue;
            if (!map[piece]) {
              map[piece] = listConcat(prefix, [rowLead, trails[j]]);
            }
          }
        }
      };
      if (indexOfOf(['shift_jis', 'euc-jp', 'gbk', 'gb18030', 'big5', 'euc-kr'], label) !== -1) {
        probeRows([]);
        if (label === 'euc-jp') probeRows([0x8f]);
      }
      formEncoders[label] = map;
      return map;
    }
    /* One name or value as the urlencoded serializer writes it in
     * the form's encoding: the encoding's bytes, percent-encoded
     * outside the serializer's safe set, a space as '+'. A
     * character the encoding cannot write stands as its numeric
     * character reference, as a native submission writes it. */
    function encodeFormComponent(text, map) {
      var out = '';
      var writeByte = function (byte) {
        var ch = stringFromCharCode(byte);
        if (regexpTest(/[A-Za-z0-9*\-._]/, ch)) out += ch;
        else if (byte === 0x20) out += '+';
        else {
          out += '%' + (byte < 16 ? '0' : '') +
            stringToUpperCase(numberToString(byte, 16));
        }
      };
      for (var i = 0; i < text.length;) {
        var ch = text[i];
        var code = stringCharCodeAt(text, i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
          ch = sliceOf(text, i, i + 2);
        }
        i += ch.length;
        var bytes = map[ch];
        if (bytes) {
          for (var j = 0; j < bytes.length; j++) writeByte(bytes[j]);
        } else {
          var ref = '&#' + stringCodePointAt(ch, 0) + ';';
          for (var k = 0; k < ref.length; k++) {
            writeByte(stringCharCodeAt(ref, k));
          }
        }
      }
      return out;
    }

    function buildGetUrl(form, submitter) {
      var real = submissionUrl(form, submitter);
      if (!real) return null;
      var u = new NativeURL(real);
      var fd;
      try {
        fd = submitter ? new NativeFormData(form, submitter) : new NativeFormData(form);
      } catch (err) {
        fd = new NativeFormData(form);
      }
      var entries = [];
      listForEach(fd, function (value, key) {
        pushItem(entries, [key, typeof value === 'string' ? value : value.name]);
      });
      /* An image submitter contributes name.x / name.y (or x / y). */
      if (submitter && localNameOf(submitter) === 'input' &&
          stringToLowerCase(NativeString(callFn(getAttr, submitter, 'type') || '')) === 'image') {
        var coords = takeImageCoords(submitter);
        var base = callFn(getAttr, submitter, 'name');
        var xKey = base ? base + '.x' : 'x';
        var yKey = base ? base + '.y' : 'y';
        var has = function (key) {
          return listSome(entries, function (entry) { return entry[0] === key; });
        };
        if (!has(xKey)) pushItem(entries, [xKey, NativeString(coords.x)]);
        if (!has(yKey)) pushItem(entries, [yKey, NativeString(coords.y)]);
      }
      var encoding = formEncoding(form);
      if (!encoding) {
        var params = new NativeURLSearchParams();
        listForEach(entries, function (entry) {
          paramsAppend(params, entry[0], entry[1]);
        });
        u.search = urlSearchParamsToString(params);
      } else {
        var map = formEncoder(encoding);
        u.search = listJoin(listMap(entries, function (entry) {
          /* The _charset_ field reports the submission encoding;
           * the entry list leaves it for the submission to fill. */
          var value = entry[0] === '_charset_' && entry[1] === ''
            ? encoding : entry[1];
          return encodeFormComponent(entry[0], map) + '=' +
            encodeFormComponent(value, map);
        }), '&');
      }
      return toAbsolute(u.href);
    }

    // 'native': the browser's own submission continues (the target attribute
    // may have been re-pointed). 'handled': Yoroxy already navigated.
    function handleFormPlan(plan, ev) {
      clearFormModifier(plan.submitter);
      if (plan.mode === 'blocked') {
        if (ev) ev.preventDefault();
        if (plan.reason === 'opaque') {
          notifyShell('opaque-navigation-blocked');
        }
        plan.restore();
        return 'handled';
      }
      /* An unknown external scheme the user submitted to: the shell
       * confirms it, and only then does the native submission run,
       * form data and all, exactly as a known scheme's would. */
      if (plan.mode === 'external') {
        if (ev) ev.preventDefault();
        plan.restore();
        confirmShellAction('external-scheme', { scheme: plan.scheme },
          function (allowed) {
            if (!allowed) return;
            /* The confirmation covers the scheme it named, not
             * whatever the form stands as when it answers: a
             * page rewriting the form while the confirmation
             * stands - another scheme, a _blank target on an
             * http(s) action - would otherwise submit
             * unconfirmed, into a real page in the _blank
             * form. The form is therefore planned again as it
             * stands, and only a plan still naming the
             * confirmed scheme submits natively on the
             * confirmation; any other plan stands as a fresh
             * submission's would, a different unknown scheme
             * asking its own confirmation included. */
            var fresh;
            try {
              fresh = planForm(plan.form, plan.submitter, true);
            } catch (err) {
              return;
            }
            if (!fresh) {
              /* A plain submission stands native, as the
               * settle path leaves it; a method=dialog form
               * the page rewrote it into submits nowhere, the
               * dialog it would close not being the hand-off
               * the user confirmed. */
              var method = (plan.submitter &&
                  callFn(hasAttr, plan.submitter, 'formmethod')
                ? callFn(getAttr, plan.submitter, 'formmethod')
                : callFn(getAttr, plan.form, 'method')) || 'get';
              if (stringToLowerCase(NativeString(method)) !==
                  'dialog') {
                selfSubmitNative(plan.form, plan.submitter);
              }
              return;
            }
            if (fresh.mode === 'external' &&
                fresh.scheme === plan.scheme) {
              selfSubmitNative(fresh.form, fresh.submitter);
              return;
            }
            fresh.restore = neutralize(fresh.holder, fresh.attr);
            if (handleFormPlan(fresh, null) === 'native') {
              selfSubmitNative(fresh.form, fresh.submitter);
            }
          });
        return 'handled';
      }
      /* Re-points the submission URL attribute at a frame prefix for
       * a native submission: the submitter's formaction when present,
       * since that is the URL the browser uses, otherwise the form's
       * action. The attribute is restored after the submission has
       * been taken, and only while it still holds the value set
       * here. The comparison reads the underlying attribute, since
       * getAttribute unrewrites the proxied path and never equals
       * it; restoring goes through the hooked setter, which puts
       * the original value back in its proxied form. */
      function repointSubmission(prefix, action, subframe,
          opaqueMark, referrerSource, referrerPolicy) {
        if (!prefix || !action) return;
        var holder = plan.submitter && callFn(hasAttr, plan.submitter, 'formaction')
          ? plan.submitter : plan.form;
        var attr = holder === plan.submitter ? 'formaction' : 'action';
        var proxiedAction = proxiedTarget(action, prefix, subframe,
          referrerPolicy || null, opaqueMark, referrerSource);
        // The hooked setAttribute would rewrite the proxied path again
        // as a path on the target origin; set it natively.
        var hadAction = callFn(hasAttr, holder, attr);
        var oldAction = hadAction ? callFn(getAttr, holder, attr) : null;
        if (nativeSetAttr) nativeSetAttr(holder, attr, proxiedAction);
        else callFn(setAttr, holder, attr, proxiedAction);
        callFn(nativeSetTimeout, o, function () {
          try {
            var current = nativeGetAttr
              ? nativeGetAttr(holder, attr)
              : callFn(getAttr, holder, attr);
            if (current !== proxiedAction) return;
            if (hadAction) callFn(setAttr, holder, attr, oldAction);
            else callFn(removeAttr, holder, attr);
          } catch (err) { /* ignore */ }
        }, 0);
      }
      if (plan.mode === 'self-get') {
        var getUrl = null;
        try { getUrl = buildGetUrl(plan.form, plan.submitter); } catch (err) { /* ignore */ }
        if (getUrl) {
          if (ev) ev.preventDefault();
          plan.restore();
          navigateWindow(o, getUrl);
          return 'handled';
        }
        /* The address could not be built: the native submission
         * below is the fallback, plain query and all. */
        repointSubmission(framePrefix, submissionUrl(plan.form, plan.submitter),
          !isTabTop(),
          sandboxOpaqueDocument() ? (isTabTop() ? '3' : '1') : null,
          navigationReferrerUrl());
        callFn(nativeSetTimeout, o, function () { plan.restore(true); }, 0);
        return 'native';
      }
      if (plan.mode === 'self' || !shell) {
        /* A native submission in this frame. The attribute may stand
         * in an unproxied form, so re-point it at this
         * tab's prefix first; a non-http(s) action keeps its native
         * behaviour. The target stays neutralized until the timers
         * run, after the submission has been taken. The
         * re-pointed action names this document as the
         * submission's referrer source and marks a nested
         * destination a subframe, so its cookies, Origin and
         * Referer are this document's, never the destination
         * frame's. */
        repointSubmission(framePrefix, submissionUrl(plan.form, plan.submitter),
          !isTabTop(),
          sandboxOpaqueDocument() ? (isTabTop() ? '3' : '1') : null,
          navigationReferrerUrl());
        callFn(nativeSetTimeout, o, function () { plan.restore(true); }, 0);
        return 'native';
      }

      if (plan.method !== 'post') {
        var url = null;
        try { url = buildGetUrl(plan.form, plan.submitter); } catch (err) { /* ignore */ }
        if (!url) {
          if (ev) ev.preventDefault();
          plan.restore();
          return 'handled';
        }
        if (ev) ev.preventDefault();
        plan.restore();
        plan.url = url;
        runPlan(plan);
        return 'handled';
      }

      // POST: submit natively into the chosen frame so the body survives.
      // For a new shell tab the form's action is re-pointed at that tab's
      // frame prefix, so the request is owned by the receiving tab.
      var frameName = null;
      var targetPrefix = null;
      var destSubframe = false;
      var tempNameWindow = null;
      var tempNameOld = null;
      /* A temporary name on the tab's top document is not the page
       * renaming itself: the shell is told just before the set
       * and just before the restore, in the same synchronous
       * step, so it adopts both values without a registry
       * rename (the note arms it for the one set that follows;
       * a second note with no set between disarms it, which is
       * how a set that threw is unwound). The temporary name is
       * far below the 200-character window-name cap. */
      function noteTempName(win) {
        if (win !== tabTop || !shell) return;
        try { callShell('noteTempWindowName', [win]); } catch (err) { /* ignore */ }
      }
      function restoreTempName() {
        if (!tempNameWindow) return;
        try {
          if (tempNameWindow.name === frameName) {
            noteTempName(tempNameWindow);
            try {
              tempNameWindow.name = tempNameOld;
            } catch (err) {
              noteTempName(tempNameWindow);
              throw err;
            }
          }
        } catch (err) { /* ignore */ }
      }
      if (plan.mode === 'top' || plan.mode === 'parent') {
        var destWindow = plan.mode === 'top' ? tabTop : getParent(o);
        destSubframe = destWindow !== tabTop;
        frameName = destWindow.name;
        if (!frameName) {
          /* Give the destination frame a temporary name to submit into,
           * restored once the submission has been taken. */
          tempNameWindow = destWindow;
          tempNameOld = destWindow.name || '';
          frameName = 'yoroxy-form-' + sliceOf(numberToString(mathRandom(), 36), 2, 10);
          noteTempName(destWindow);
          try {
            destWindow.name = frameName;
          } catch (err) {
            noteTempName(destWindow);
            frameName = null;
          }
        }
      } else if (plan.mode === 'named') {
        var found = findNavigableFrameByName(plan.name);
        if (found && found.name) {
          frameName = found.name;
          destSubframe = found !== tabTop;
        }
      }
      if (!frameName &&
          (plan.mode === 'fg' || plan.mode === 'bg' || plan.mode === 'named')) {
        var prep = null;
        try {
          prep = callShell('prepareFormTarget', [{
            opener: o,
            /* A Ctrl-click submission's tab stands in the
             * background; every other new-tab submission comes
             * forward. */
            active: plan.mode !== 'bg',
            /* A modifier submission to a named target keeps the
             * name, as a modifier link click does. */
            name: plan.name || null,
            noopener: plan.noopener,
            noreferrer: plan.noreferrer,
            source: plan.source,
            userActivated: plan.source === 'script' ? claimActivation() : true,
            sandboxRestrictions: popupSandboxRestrictions()
          }]);
        } catch (err) { /* ignore */ }
        /* Every failure to prepare the target stops the submission:
         * an explicit abort from the shell (which shows the notice),
         * no answer at all, or a target without the receiving tab's
         * frame prefix, whose POST would be owned by this tab's frame
         * instead. None of them falls back to submitting in the
         * current frame, which would navigate the opener away into a
         * browsing context the form did not name. */
        if (!prep || prep.abort || !prep.frameName || !prep.framePrefix) {
          if (ev) ev.preventDefault();
          plan.restore();
          return 'handled';
        }
        frameName = prep.frameName;
        targetPrefix = prep.framePrefix;
      }
      if (!frameName) {
        restoreTempName();
        if (ev) ev.preventDefault();
        plan.restore();
        return 'handled';
      }
      /* Re-point at the receiving tab's prefix for a new tab, so the
       * request is owned by that tab, and at this tab's prefix for a
       * frame of this tab, whose attribute may stand in an
       * unproxied form. A non-http(s) submission URL has no proxied
       * form: into a new tab the submission stops rather than leaving
       * the proxy; into a frame of this tab it keeps its native
       * behaviour. */
      var action = submissionUrl(plan.form, plan.submitter);
      if (!action && targetPrefix) {
        restoreTempName();
        if (ev) ev.preventDefault();
        plan.restore();
        return 'handled';
      }
      /* The submission's referrer source is this document,
       * named in codec form on the re-pointed action: into a
       * new tab the request otherwise goes out with no
       * Referer, no Origin and a fetch site of none where a
       * browser sends this page's, and into a frame of this
       * tab the vendor judge would read the destination
       * frame's standing document as the client and send its
       * Origin and Referer instead of this document's. A
       * sandbox-opaque document names no referrer and stands
       * as the $so=3 opaque initiator into a top-level
       * context, the $so=1 form into a nested frame. A form's
       * rel=noreferrer suppresses the Referer only into the
       * new tab it creates, where a browser also sends an
       * Origin of "null" on the submission, so no referrer
       * source is named there and the no-referrer policy
       * stands; into a frame already standing a browser
       * sends both, so neither stands there. */
      var destMark = !sandboxOpaqueDocument() ? null
        : (targetPrefix || !destSubframe ? '3' : '1');
      repointSubmission(targetPrefix || framePrefix, action,
        destSubframe, destMark,
        targetPrefix && plan.noreferrer ? '' : navigationReferrerUrl(),
        targetPrefix && plan.noreferrer ? 'no-referrer' : null);
      if (plan.noreferrer && !relFlags(plan.form).noreferrer) {
        var oldRel = callFn(getAttr, plan.form, 'rel');
        callFn(setAttr, plan.form, 'rel', oldRel ? oldRel + ' noreferrer' : 'noreferrer');
        callFn(nativeSetTimeout, o, function () {
          if (oldRel === null) callFn(removeAttr, plan.form, 'rel');
          else callFn(setAttr, plan.form, 'rel', oldRel);
        }, 0);
      }
      callFn(setAttr, plan.holder, plan.attr, frameName);
      callFn(nativeSetTimeout, o, function () {
        plan.restore(true);
        restoreTempName();
      }, 0);
      /* A modifier click on the submitter makes the browser open a
       * new browsing context for the submission whatever target the
       * form names, so the native default action would post into a
       * real window and leave the prepared shell tab blank. Stop it
       * and submit into the named frame directly; the submit event
       * has already run, so no handler or validation is skipped
       * that the click itself had not already passed. The settle
       * timer path reaches here with no event and performs the same
       * submission itself, so it stays 'native' there. */
      if (plan.modifierClick && ev) {
        ev.preventDefault();
        selfSubmitNative(plan.form, plan.submitter);
        return 'handled';
      }
      return 'native';
    }

    /* The form and submitter as the event path sees them, so a form in
     * a shadow tree is found even though ev.target is retargeted to the
     * host. A form in a recorded closed shadow tree is found through
     * the tree's focused element, as a link there is; a form in a
     * declarative closed tree cannot be found, and its submission
     * proceeds natively into this frame: the rewriting stands its
     * target and formtarget _self and an unknown-scheme action
     * javascript:void(0) (vendor/scramjet/UPSTREAM.md). A GET
     * submission there still appends its fields as a plain query
     * after the proxied action, and the allow-forms sandbox token
     * is not judged for it, as no planning reaches it. */
    function submitParts(ev) {
      var path = callFn(nativeEventComposedPath, ev);
      var form = null;
      var submitter = ev.submitter || null;
      var chain = closedShadowChain(ev, path);
      var parts = chain ? listConcat(chain, path) : path;
      for (var i = 0; i < parts.length; i++) {
        var n = parts[i];
        if (!n || nodeTypeOf(n) !== 1) continue;
        if (!submitter && (localNameOf(n) === 'button' ||
            localNameOf(n) === 'input')) {
          var type = stringToLowerCase(NativeString(callFn(getAttr, n, 'type') || ''));
          if (type === 'submit' || type === 'image' ||
              (localNameOf(n) === 'button' && !type)) {
            submitter = n;
          }
        }
        if (localNameOf(n) === 'form') { form = n; break; }
      }
      if (!form && ev.target && localNameOf(ev.target) === 'form') {
        form = ev.target;
      }
      return { form: form, submitter: submitter };
    }

    /* Submits the form natively without firing the submit event again
     * (the page's handlers have already run for this submission). A
     * named submitter contributes its entry through a temporary hidden
     * input, since form.submit() itself adds no submitter entry; an
     * image submitter contributes its coordinates the same way. */
    function selfSubmitNative(form, submitter) {
      var added = [];
      var overrides = [];
      try {
        /* form.submit() reads the form's own attributes, so the
         * submitter's formaction / formmethod / formtarget /
         * formenctype are applied to the form for this submission
         * and restored after it. The action is copied as the
         * underlying attribute, verbatim and natively: that is the
         * proxied path the browser would have submitted to, under
         * this tab's prefix or the receiving tab's when the plan
         * already re-pointed it. The form's own underlying action
         * is likewise captured and restored verbatim; the
         * unrewritten values getAttribute reports would submit to
         * the shell origin if set natively. */
        if (submitter) {
          listForEach([['formaction', 'action'], ['formmethod', 'method'],
           ['formtarget', 'target'], ['formenctype', 'enctype']
          ], function (pair) {
            if (!callFn(hasAttr, submitter, pair[0])) return;
            var had = callFn(hasAttr, form, pair[1]);
            var native = pair[1] === 'action' && !!nativeGetAttr && !!nativeSetAttr;
            var oldValue = had
              ? (native ? nativeGetAttr(form, pair[1]) : callFn(getAttr, form, pair[1]))
              : null;
            if (native && had && oldValue === null) {
              native = false;
              oldValue = callFn(getAttr, form, pair[1]);
            }
            pushItem(overrides, {
              attr: pair[1], had: had, value: oldValue, native: native
            });
            var value = native ? nativeGetAttr(submitter, pair[0]) : null;
            if (value !== null && value !== undefined) {
              nativeSetAttr(form, pair[1], value);
            } else {
              callFn(setAttr, form, pair[1], callFn(getAttr, submitter, pair[0]));
            }
          });
        }
        if (submitter) {
          var name = callFn(getAttr, submitter, 'name');
          var type = stringToLowerCase(NativeString(callFn(getAttr, submitter, 'type') || ''));
          var entries = [];
          if (localNameOf(submitter) === 'input' && type === 'image') {
            var coords = takeImageCoords(submitter);
            pushItem(entries, [name ? name + '.x' : 'x', NativeString(coords.x)]);
            pushItem(entries, [name ? name + '.y' : 'y', NativeString(coords.y)]);
          } else if (name) {
            pushItem(entries, [name, callFn(getAttr, submitter, 'value') || '']);
          }
          listForEach(entries, function (entry) {
            var input = createElement('input');
            input.type = 'hidden';
            input.name = entry[0];
            input.value = entry[1];
            form.appendChild(input);
            pushItem(added, input);
          });
        }
        callFn(nativeFormSubmit, form);
      } catch (err) { /* a disconnected form submits nowhere */ }
      listForEach(overrides, function (override) {
        try {
          if (override.had) {
            if (override.native) {
              nativeSetAttr(form, override.attr, override.value);
            } else {
              callFn(setAttr, form, override.attr, override.value);
            }
          } else {
            callFn(removeAttr, form, override.attr);
          }
        } catch (err) { /* ignore */ }
      });
      listForEach(added, function (input) {
        try { removeNode(input); } catch (err) { /* ignore */ }
      });
    }

    /* Settles a submission whose dispatch never reached the bubble
     * listener (a handler stopped propagation): the native default
     * action ran against the neutralized action and went nowhere, so
     * the submission is performed here, re-planned from the form as
     * the page's handlers left it. A submission the page cancelled is
     * not performed. */
    function settleSubmitTimer(ev, plan) {
      if (stateGet(pending, ev) !== plan) return;
      stateDelete(pending, ev);
      if (plan.removeCancelCheck) plan.removeCancelCheck();
      plan.restore();
      if (plan.pagePrevented || ev.defaultPrevented) {
        clearFormModifier(plan.submitter);
        return;
      }
      var fresh;
      try {
        fresh = planForm(plan.form, plan.submitter, ev.isTrusted);
      } catch (err) {
        /* Planning failed: submitting natively would run the
         * submission unplanned, target and all. It does not
         * run. */
        clearFormModifier(plan.submitter);
        return;
      }
      if (!fresh) {
        selfSubmitNative(plan.form, plan.submitter);
        return;
      }
      fresh.restore = neutralize(fresh.holder, fresh.attr);
      if (handleFormPlan(fresh, null) === 'native') {
        selfSubmitNative(fresh.form, fresh.submitter);
      }
    }

    function onSubmitCapture(ev) {
      if (o.document !== patchDocument) return;
      if (ev.defaultPrevented) return;
      var parts;
      var plan;
      try {
        parts = submitParts(ev);
        if (!parts.form) return;
        plan = planForm(parts.form, parts.submitter, ev.isTrusted);
      } catch (err) {
        /* Planning failed: the native submission must not run
         * unplanned. The price is the submission itself. */
        try { ev.preventDefault(); } catch (ignore) { /* ignore */ }
        return;
      }
      if (!plan) return;
      /* The page's own cancellation is tracked, as for links: the
       * wrapper sees preventDefault calls, and a check on the form
       * itself sees an inline handler's `return false`, which never
       * calls it. The check does not prevent the default itself; the
       * neutralized action below is what keeps the native submission
       * harmless until the bubble listener or the settle timer runs. */
      var nativePreventDefault = ev.preventDefault;
      try {
        ev.preventDefault = function () {
          plan.pagePrevented = true;
          return callFn(nativePreventDefault, ev);
        };
      } catch (err) { /* a frozen event: cancellation cannot be tracked */ }
      try {
        var cancelCheck = function (ev2) {
          if (ev2 === ev && ev.defaultPrevented) plan.pagePrevented = true;
        };
        callFn(nativeAddEventListener, parts.form, 'submit', cancelCheck);
        plan.removeCancelCheck = function () {
          try { callFn(nativeRemoveEventListener, parts.form, 'submit', cancelCheck); } catch (err) { /* ignore */ }
        };
      } catch (err) { /* ignore */ }
      /* Target and submission URL are both neutralized for the rest of
       * the dispatch: if propagation stops before the bubble listener,
       * the native default action submits to javascript:void(0) in
       * this frame instead of navigating it, and the settle timer
       * performs the real submission. Handlers reading the action or
       * formaction during the dispatch see the neutral value. */
      try {
        var restoreTarget = neutralize(plan.holder, plan.attr);
        var restoreAction = neutralize(plan.form, 'action', NEUTRAL_HREF);
        var restoreFormAction = plan.submitter && callFn(hasAttr, plan.submitter, 'formaction')
          ? neutralize(plan.submitter, 'formaction', NEUTRAL_HREF)
          : null;
        plan.restore = function (force) {
          if (restoreFormAction) restoreFormAction(force);
          restoreAction(force);
          restoreTarget(force);
        };
        stateSet(pending, ev, plan);
        callFn(nativeSetTimeout, o, function () {
          settleSubmitTimer(ev, plan);
        }, 0);
      } catch (err) {
        /* Neutralizing failed after planning: the native
         * submission must not run unplanned, as a planning
         * failure's must not. The price is the submission. */
        try { ev.preventDefault(); } catch (ignore) { /* ignore */ }
      }
    }

    function onSubmitBubble(ev) {
      var plan = stateGet(pending, ev);
      if (!plan) return;
      stateDelete(pending, ev);
      if (plan.removeCancelCheck) plan.removeCancelCheck();
      if (ev.defaultPrevented) {
        clearFormModifier(plan.submitter);
        plan.restore();
        return;
      }
      /* Re-plan from the form as the page's handlers left it, with the
       * neutralized attributes restored first so it reads the real
       * ones. */
      plan.restore();
      var parts;
      var fresh;
      try {
        parts = submitParts(ev);
        fresh = parts.form
          ? planForm(parts.form, parts.submitter, ev.isTrusted) : null;
      } catch (err) {
        /* Planning failed, as in onSubmitCapture: the native
         * submission does not run unplanned. */
        try { ev.preventDefault(); } catch (ignore) { /* ignore */ }
        return;
      }
      if (!fresh) {
        /* A plain submission proceeds natively; one whose target would
         * still open a real window does not. */
        try {
          var holder = parts.submitter && callFn(hasAttr, parts.submitter, 'formtarget')
            ? parts.submitter : parts.form;
          var attr = holder === parts.submitter ? 'formtarget' : 'target';
          if (holder && parseTarget(elementTarget(holder, attr)).kind !== 'self') {
            ev.preventDefault();
          }
        } catch (err) {
          try { ev.preventDefault(); } catch (ignore) { /* ignore */ }
        }
        return;
      }
      try {
        fresh.restore = neutralize(fresh.holder, fresh.attr);
        handleFormPlan(fresh, ev);
      } catch (err) {
        /* Handling failed before the native submission was
         * stopped or re-pointed: it must not run unplanned,
         * target and action as they stand, as a planning
         * failure's must not. The price is the submission. */
        try { ev.preventDefault(); } catch (ignore) { /* ignore */ }
        if (fresh.restore) {
          try { fresh.restore(); } catch (ignore) { /* ignore */ }
        }
      }
    }

    var nativeFormSubmit = null;
    install(function () {
      nativeFormSubmit = o.HTMLFormElement.prototype.submit;
      o.HTMLFormElement.prototype.submit = function () {
        var plan;
        try {
          plan = planForm(this, null, false);
        } catch (err) {
          /* Planning failed: the native submission does not run
           * unplanned. */
          return undefined;
        }
        if (!plan) return applyFn(nativeFormSubmit, this, arguments);
        plan.restore = neutralize(plan.holder, plan.attr);
        if (handleFormPlan(plan, null) === 'handled') return undefined;
        return applyFn(nativeFormSubmit, this, arguments);
      };
    });

    /* ---- window.open / window.close ------------------------------------ */
    /*
     * window.open never returns a real Window. The shell's handle is a
     * shell-realm object and a frame of this tab is a real window whose
     * location would leave the proxy; either would also hand the page a
     * foreign realm's Function constructor (w.location.assign.constructor).
     * So every result is a facade built in this realm, location object
     * included, delegating through closures the page cannot inspect. No
     * shell-realm object or function is ever returned.
     *
     * Facade functions have a null `prototype`, so no facade
     * function leads the page, through
     * fn.prototype.[[Prototype]].constructor, to the Object and
     * Function constructors of whichever realm created it. The
     * facades also define $scramjet__top/$scramjet__parent
     * themselves, as defineFacade already does for
     * $scramjet__location, so rewritten page scripts reading
     * w.top/w.parent answer from the facade, not from the getters
     * Scramjet defines on Object.prototype.
     */
    /* Sever one facade function's prototype link. `name` restores
     * the name the function would have had from its assignment
     * site, which passing it through here would lose. */
    function facadeFunction(fn, name) {
      fn.prototype = null;
      if (name) objectDefineProperty(fn, 'name', { value: name });
      return fn;
    }
    function realUrlOf(w) {
      try {
        var href = getLocation(w).href;
        if (href === 'about:blank') return href;
        var decoded = decodeProxied(href);
        if (decoded) return decoded.href;
      } catch (err) { /* ignore */ }
      /* A base read that throws answers as an unknown window
       * does: the facade and its origin judgement stand
       * closed instead of the throw escaping into a judge
       * whose failure direction is not this patch's to say. */
      return w === o
        ? (safeDocumentBaseURI() || 'about:blank') : 'about:blank';
    }

    /* Whether this document may read another context's URL: same site
     * origin as this document, or about:blank. Cross-origin reads throw,
     * as they do for a real cross-origin Window. */
    function canReadUrl(url) {
      if (!url || url === 'about:blank') return true;
      if (isOpaque()) return false;
      /* A sandbox-opaque document's origin is "null" to every other
       * document, its embedder included, whatever the real origins
       * say. */
      for (var i = 0; i < sandboxRestrictions.length; i++) {
        if (indexOfOf(sandboxRestrictions[i], 'allow-same-origin') === -1) {
          return false;
        }
      }
      try {
        var cur = currentRealUrl();
        return !!cur && originOf(url) === cur.origin;
      } catch (err) {
        return false;
      }
    }
    function securityError() {
      try {
        return new NativeDOMException('Blocked a frame with origin from accessing a cross-origin frame.', 'SecurityError');
      } catch (err) {
        var e = new NativeError('Blocked a frame with origin from accessing a cross-origin frame.');
        e.name = 'SecurityError';
        return e;
      }
    }

    /* Whether this document may read w itself, and the window
     * a parent/top access answers for w. Judged here, not
     * through the vendor judge: that judge walks .parent to
     * place a window, and the parent getter below is what it
     * would walk into, recursing without bound. Same real
     * origin and neither side sandbox-opaque answers the real
     * window, as the vendor judge does; a sandbox-restricted
     * document reaches an ancestor only through the facade. */
    function canReadWindow(w, url) {
      if (boot.isSandboxOpaque) {
        try {
          if (callHost(boot.isSandboxOpaque, null, [w])) return false;
        } catch (err) {
          /* The sandbox judgement could not be read: the
           * window stands unreadable, as a planning failure
           * stands unrun, instead of the URL judgement alone
           * handing out a sandbox-opaque document's window. */
          return false;
        }
      }
      return canReadUrl(url === undefined ? realUrlOf(w) : url);
    }
    function judgeDirect(w) {
      if (w === o) return o;
      if (sandboxRestrictions.length === 0 && canReadWindow(w)) {
        return w;
      }
      return wrapWindow(w);
    }
    /* A child still standing on its initial about:blank
     * document reads as same-origin, but its frame element
     * may already name a cross-origin destination the
     * navigation has not committed to - inside a custom
     * element reaction the commit waits for the reaction
     * stack, so the inserting script meets the initial
     * document. Answering the real window there hands out a
     * reference that stays readable after the cross-origin
     * document commits (it stands on the app origin, as
     * this document does). The named destination therefore
     * judges the child while it stands blank: only a srcdoc
     * or a same-origin http(s) destination keeps the usual
     * judgement, and every other standing answers the
     * facade, whose document stands readable only while
     * the initial document does, as a browser answers it,
     * and throws once a cross-origin document commits. An
     * element this document cannot find - a closed shadow
     * tree's frame, a sibling named from another frame -
     * names no destination here, and an element naming
     * none may already stand under a navigation a form
     * target or a location assignment started, which an
     * idle blank cannot be told from; both stand
     * unreadable the same way. The cost is a blank child's
     * window standing as the facade, one object on the
     * named, indexed, contentWindow and message-source
     * routes alike, where a browser answers the real
     * window; a same-origin or srcdoc destination named
     * by an element in this document or an open shadow
     * tree keeps the real window. */
    function pendingUnreadable(w) {
      try {
        /* A committed web document in another tab stands
         * undecodable here and reads as about:blank above;
         * the host decoding names it, and it stands pending
         * on nothing. */
        if (hostRealUrlOf && hostRealUrlOf(w)) return false;
        if (realUrlOf(w) !== 'about:blank') return false;
        var tags = ['iframe', 'frame', 'object', 'embed'];
        /* Only an iframe's srcdoc names its destination; a
         * srcdoc attribute on a frame, object or embed is
         * inert beside the src or data that does. */
        function destinationUnreadable(el, tag) {
          if (tag === 'iframe' &&
              callFn(getAttr, el, 'srcdoc') !== null) return false;
          var dest = callFn(getAttr, el,
            tag === 'object' ? 'data' : 'src');
          var abs = dest ? toAbsolute(dest) : null;
          return !(abs && canReadUrl(abs));
        }
        function findIn(root) {
          for (var t = 0; t < tags.length; t++) {
            var els = root === patchDocument
              ? elementsByTag(root, tags[t]) : queryAll(root, tags[t]);
            for (var i = 0; i < els.length; i++) {
              var getter = nativeContentWindowGetters[tags[t]];
              var child = null;
              try { child = getter && callFn(getter, els[i]); }
              catch (err) { /* not this element */ }
              if (child === w) {
                return destinationUnreadable(els[i], tags[t]);
              }
            }
          }
          return null;
        }
        var found = findIn(patchDocument);
        if (found !== null) return found;
        /* The element stands in no light tree here: an open
         * shadow tree's frame names its destination there,
         * so those trees stand searched before the child
         * stands unreadable for want of an element. */
        var roots = [];
        function collectRoots(root) {
          var els = queryAll(root, '*');
          for (var i = 0; i < els.length; i++) {
            var shadow = getShadowRoot(els[i]);
            if (shadow) pushItem(roots, shadow);
          }
        }
        collectRoots(patchDocument);
        while (roots.length) {
          var root = roots[roots.length - 1];
          roots.length--;
          found = findIn(root);
          if (found !== null) return found;
          collectRoots(root);
        }
      } catch (err) {
        /* The destination could not be judged: the facade
         * stands, as it does for a cross-origin destination,
         * instead of the real window a committed cross-origin
         * document would keep readable. */
        return true;
      }
      return true;
    }
    function judgeChild(w) {
      if (!pendingUnreadable(w)) return judgeWindow(w);
      /* The vendor judge stands first where it already
       * answers a facade - a sandboxed child's initial
       * document, hooked and marked opaque there, throws
       * through that facade - and only a real window it
       * hands back for the pending child is replaced. */
      var judged = judgeWindow(w);
      return judged === w ? wrapWindow(w) : judged;
    }
    /* The judge the vendor routes a window through where a
     * page names one by its element (contentWindow,
     * contentDocument), by a window.open result, or by a
     * message's source, registered on the client below in
     * place of the vendor judge: the pending judgement
     * stands on those routes as it does on the named and
     * indexed ones, so no route hands out the real window
     * of a child still standing on its initial document
     * under a cross-origin or unnamed destination. This
     * document's own window and a facade already standing
     * answer through the vendor judge as they did. */
    function judgeWindowRoute(w) {
      if (!w || (typeof w !== 'object' &&
          typeof w !== 'function') || w === o) {
        return judgeWindow(w);
      }
      try {
        if (w.__yoroxyFacade) return judgeWindow(w);
      } catch (err) { /* the pending judgement stands */ }
      return judgeChild(w);
    }

    /* A page-realm Location facade. `read` gives the current real URL,
     * `assign` / `replace` navigate, `reload` reloads, `setHash` sets the
     * fragment of the same document. Reading the URL is gated by
     * `canRead` (cross-origin reads throw); navigating is not. */
    function makeLocation(read, assign, replace, reload, setHash, canRead) {
      var loc = {};
      function readChecked() {
        if (canRead && !canRead()) throw securityError();
        return read();
      }
      facadeFunction(readChecked, 'get href');
      function parsed() {
        try { return new NativeURL(readChecked()); } catch (err) {
          if (err && err.name === 'SecurityError') throw err;
          return null;
        }
      }
      objectDefineProperty(loc, 'href', {
        get: readChecked,
        set: facadeFunction(function (value) { assign(value); },
          'set href'),
        enumerable: true
      });
      function componentGetter(key) {
        return facadeFunction(function () {
          var u = parsed(); return u ? u[key] : '';
        }, 'get ' + key);
      }
      objectDefineProperty(loc, 'origin', {
        get: componentGetter('origin'),
        enumerable: true
      });
      /* A component assignment navigates to the address with
       * that component replaced, as a browser's Location setter
       * does; cross-origin it throws, as the read does. */
      listForEach(['protocol', 'host', 'hostname', 'port', 'pathname', 'search'], function (key) {
          objectDefineProperty(loc, key, {
            get: componentGetter(key),
            set: facadeFunction(function (value) {
              var u = parsed();
              if (!u) return;
              u[key] = NativeString(value);
              assign(u.href);
            }, 'set ' + key),
            enumerable: true
          });
        });
      objectDefineProperty(loc, 'hash', {
        get: componentGetter('hash'),
        set: facadeFunction(function (value) {
          setHash(NativeString(value));
        }, 'set hash'),
        enumerable: true
      });
      loc.assign = facadeFunction(function (value) { assign(value); }, 'assign');
      loc.replace = facadeFunction(function (value) { replace(value); }, 'replace');
      loc.reload = facadeFunction(function () { reload(); }, 'reload');
      loc.toString = facadeFunction(function () { return readChecked(); }, 'toString');
      loc.valueOf = facadeFunction(function () { return readChecked(); }, 'valueOf');
      return loc;
    }

    /* A facade stands for a window this document may or may not
     * read, and assignment, deletion and defineProperty answer
     * as a browser answers for that window: cross-origin every
     * write but the location setter (and the name setter the
     * named-accessor sync relies on) throws SecurityError, and
     * same-origin the replaceable properties (parent, frames,
     * self, opener, length) take the assigned value as an own
     * data property, delete drops it, and a getter-only
     * property refuses the assignment. The rewritten name of a
     * property and the property itself are one property here:
     * a write through either name stands under both, and a
     * delete through either drops both, so no route reads a
     * value another route deleted. A getter-only refusal
     * through a rewritten name throws a TypeError naming the
     * property itself, never the rewritten name; that refusal
     * therefore throws in sloppy code too, where a browser
     * stays silent, because a setter cannot tell a strict
     * caller from a sloppy one (measured: the caller is null
     * for a strict script and a module alike). */
    var FACADE_SJ = {
      parent: '$scramjet__parent',
      top: '$scramjet__top',
      frames: '$scramjet__frames',
      history: '$scramjet__history',
      location: '$scramjet__location',
      opener: '$scramjet__opener'
    };
    var FACADE_RAW = {};
    listForEach(objectKeys(FACADE_SJ), function (key) {
      FACADE_RAW[FACADE_SJ[key]] = key;
    });
    var FACADE_REPLACEABLE = {
      parent: true, frames: true, self: true, opener: true,
      length: true
    };
    var FACADE_GETTER_ONLY = {
      top: true, window: true, closed: true, history: true,
      document: true, localStorage: true, sessionStorage: true,
      frameElement: true
    };
    /* The properties the facade answers itself, under either
     * name: a readable facade forwards every other property
     * of the window it stands for (below), and these never
     * forward, so deleting one cannot resurface the real
     * value - the real frame element, the real parent -
     * behind the facade's own answer. */
    var FACADE_MANAGED = {
      location: true, $scramjet__location: true, closed: true,
      name: true, opener: true, $scramjet__opener: true,
      self: true, window: true, frameElement: true,
      frames: true, $scramjet__frames: true, document: true,
      localStorage: true, sessionStorage: true, history: true,
      $scramjet__history: true, top: true, $scramjet__top: true,
      parent: true, $scramjet__parent: true, length: true,
      postMessage: true, focus: true, blur: true, close: true,
      __yoroxyFacade: true
    };
    function getterOnlyError(raw) {
      return new NativeTypeError('Cannot set property ' + raw +
        ' of #<Window> which has only a getter');
    }
    function getterOnlySetter(raw) {
      return facadeFunction(function () {
        throw getterOnlyError(raw);
      }, 'set ' + raw);
    }
    /* Every facade getter stands enumerable, as a browser's
     * window properties do; configurable is the one axis that
     * differs (top, window and document stand
     * non-configurable). */
    function defineFacadeGetter(facade, key, get, configurable) {
      objectDefineProperty(facade, key, {
        get: get, enumerable: true, configurable: !!configurable
      });
    }
    function makeFacadeProxy(canRead, childWindow, listChildren,
        shape, forwardWindow) {
      var target = {};
      var constructing = true;
      /* The facade's shape as a browser answers for the window
       * it stands for: cross-origin, constructor and __proto__
       * throw, the prototype is null (so instanceof Window and
       * instanceof Object both stand false, as natively) and
       * the toString tag is absent; readable, the tag is
       * 'Window' and the constructor and prototype are the
       * window's own where the caller can name them (a frame
       * facade), a Window-named constructor and a
       * Window-tagged prototype of its own where it cannot
       * (a shell handle, whose window's realm the page must
       * not reach; the prototype stands on null, so
       * instanceof Object stands false readable as it does
       * natively). The rest of the cross-origin
       * shape - ownKeys and the Object.prototype members
       * throwing - stands as it was: the machinery reads those
       * routes itself, and refusing them there breaks the
       * judging the facade exists for. */
      var ownWindowCtor = null;
      function shapeCtor() {
        if (shape && shape.ctor) return shape.ctor();
        if (!ownWindowCtor) {
          ownWindowCtor = facadeFunction(function () {}, 'Window');
          ownWindowCtor.prototype = {};
          ownWindowCtor.prototype.constructor = ownWindowCtor;
        }
        return ownWindowCtor;
      }
      var ownWindowProto = null;
      function shapeProto() {
        if (!canRead()) return null;
        if (shape && shape.proto) return shape.proto();
        if (!ownWindowProto) {
          ownWindowProto = objectCreate(null);
          objectDefineProperty(ownWindowProto, symbolToStringTag,
            { value: 'Window' });
          objectDefineProperty(ownWindowProto, 'constructor',
            { value: shapeCtor() });
          objectDefineProperty(ownWindowProto, 'toString', {
            value: facadeFunction(function () {
              return '[object Window]';
            }, 'toString')
          });
        }
        return ownWindowProto;
      }
      function isShapeProp(prop) {
        return prop === 'constructor' || prop === '__proto__';
      }
      function counterpart(prop) {
        /* The eval pair stands named by strings: a literal
         * eval key in this source stands rewritten to its
         * rewritten name, so a table entry for it would
         * name that name twice and the raw property would
         * never stand defined beside a claim. */
        if (prop === 'eval') return '$scramjet__eval';
        if (prop === '$scramjet__eval') return 'eval';
        return FACADE_SJ[prop] || FACADE_RAW[prop] || null;
      }
      /* Define under the named property, then mirror under its
       * counterpart name; a mirror that cannot stand leaves
       * the named property standing alone. */
      function mirror(prop, define) {
        var ok = define(prop);
        var other = counterpart(prop);
        if (ok && other) {
          try { define(other); }
          catch (err) { /* the named property stands */ }
        }
        return ok;
      }
      function defineBoth(prop, descriptor) {
        mirror(prop, function (key) {
          objectDefineProperty(target, key, descriptor);
          return true;
        });
      }
      function child(prop) {
        return childWindow && typeof prop === 'string'
          ? childWindow(prop) : null;
      }
      /* A frame facade whose window this document may read -
       * a blank child's above all, whose contentWindow now
       * stands as the facade - answers the window's other
       * properties as a same-origin WindowProxy does: its
       * realm's constructors, fetch, navigator and the
       * globals its document set, eval through the vendor
       * descriptor layer's judged wrapper. Where the window
       * may not be read nothing forwards, as a cross-origin
       * WindowProxy answers undefined there. A forwarded
       * window or document value stands judged like any
       * other named window, and this window itself answers
       * the facade. A shell handle facade forwards nothing:
       * its window's realm is the shell's to keep. Deleting
       * a forwarded property stands deleted on the facade
       * (a tombstone below) instead of resurfacing on the
       * next read, as deleting a window's own eval leaves
       * it undefined; a claim or definition clears the
       * tombstone and stands as the facade's own. */
      var deletedForwarded = objectCreate(null);
      function forwards(prop) {
        return !!forwardWindow && !FACADE_MANAGED[prop] &&
          !deletedForwarded[prop] && canRead();
      }
      function forwardedValue(prop) {
        var value = reflectGet(forwardWindow, prop, forwardWindow);
        if (value === forwardWindow) return facade;
        if (value && (typeof value === 'object' ||
            typeof value === 'function')) {
          try {
            if (value.__yoroxyFacade) return value;
            if (value.window === value) {
              return judgeWindowRoute(value);
            }
            if (value.nodeType === 9 && value.defaultView) {
              var judged = judgeWindowRoute(value.defaultView);
              return judged === value.defaultView
                ? value : judged.document;
            }
          } catch (err) {
            if (err && err.name === 'SecurityError') throw err;
            /* the value stands as it was read */
          }
        }
        return value;
      }
      var facade = new NativeProxy(target, {
        get: function (t, prop) {
          if (callFn(hasOwnPropertyFn, t, prop)) {
            return t[prop];
          }
          if (prop === symbolToStringTag) {
            return canRead() ? 'Window' : undefined;
          }
          if (isShapeProp(prop)) {
            if (!canRead()) throw securityError();
            return prop === 'constructor'
              ? shapeCtor() : shapeProto();
          }
          /* The rewritten eval name stands on
           * Object.prototype, whose getter answers undefined
           * for the facade's target: the facade answers it
           * as the eval property itself - a claimed value,
           * the forwarded judged wrapper, or undefined
           * where the window may not be read or the claim
           * stands deleted. */
          if (prop === '$scramjet__eval') {
            if (callFn(hasOwnPropertyFn, t, 'eval')) return t.eval;
            return forwards('eval')
              ? forwardedValue('eval') : undefined;
          }
          if (prop in t) return t[prop];
          var found = child(prop);
          if (found) return found;
          return forwards(prop) ? forwardedValue(prop) : undefined;
        },
        has: function (t, prop) {
          if (isShapeProp(prop) &&
              !callFn(hasOwnPropertyFn, t, prop) &&
              !canRead()) {
            throw securityError();
          }
          return prop in t || !!child(prop) ||
            (forwards(prop) && prop in forwardWindow);
        },
        getPrototypeOf: function () {
          return shapeProto();
        },
        setPrototypeOf: function () {
          return false;
        },
        preventExtensions: function () {
          return false;
        },
        ownKeys: function (t) {
          var keys = reflectOwnKeys(t);
          if (listChildren) {
            try {
              var list = listChildren();
              for (var i = 0; i < list.length; i++) {
                if (indexOfOf(keys, NativeString(i)) === -1) {
                  pushItem(keys, NativeString(i));
                }
                var nm = list[i].name;
                if (nm && indexOfOf(keys, nm) === -1 && !(nm in t)) {
                  pushItem(keys, nm);
                }
              }
            } catch (err) { /* the facade's own keys stand */ }
          }
          if (forwardWindow && canRead()) {
            try {
              var forwarded = reflectOwnKeys(forwardWindow);
              for (var j = 0; j < forwarded.length; j++) {
                var key = forwarded[j];
                if (!FACADE_MANAGED[key] &&
                    !deletedForwarded[key] &&
                    indexOfOf(keys, key) === -1) {
                  pushItem(keys, key);
                }
              }
            } catch (err) { /* the facade's own keys stand */ }
          }
          return keys;
        },
        getOwnPropertyDescriptor: function (t, prop) {
          var desc = objectGetOwnPropertyDescriptor(t, prop);
          if (desc) return desc;
          if (isShapeProp(prop) && !canRead()) {
            throw securityError();
          }
          var found = child(prop);
          if (found) {
            return {
              configurable: true, enumerable: true, value: found
            };
          }
          /* The vendor descriptor layer judges a forwarded
           * descriptor's window and eval values as it judges
           * the member read. A forwarded descriptor stands
           * configurable here whatever it stands on the real
           * window (Infinity, NaN and undefined stand
           * non-configurable there): the proxy target holds
           * no such property, and reporting it
           * non-configurable throws on the read instead of
           * answering the descriptor. */
          if (!forwards(prop)) return undefined;
          var forwardedDesc = objectGetOwnPropertyDescriptor(
            forwardWindow, prop);
          if (!forwardedDesc || forwardedDesc.configurable) {
            return forwardedDesc;
          }
          var copy = {
            enumerable: forwardedDesc.enumerable,
            configurable: true
          };
          if ('value' in forwardedDesc) {
            copy.value = forwardedDesc.value;
            copy.writable = forwardedDesc.writable;
          } else {
            copy.get = forwardedDesc.get;
            copy.set = forwardedDesc.set;
          }
          return copy;
        },
        set: function (t, prop, value) {
          if (constructing) {
            t[prop] = value;
            return true;
          }
          var raw = FACADE_RAW[prop] || prop;
          var desc = objectGetOwnPropertyDescriptor(t, prop);
          /* The location and name setters stand cross-origin,
           * as a browser's location setter does. */
          if ((raw === 'location' || raw === 'name') &&
              desc && typeof desc.set === 'function') {
            callFn(desc.set, facade, value);
            return true;
          }
          if (!canRead()) throw securityError();
          if (!FACADE_REPLACEABLE[raw]) {
            if (FACADE_GETTER_ONLY[raw]) {
              if (FACADE_RAW[prop]) throw getterOnlyError(raw);
              return false;
            }
            if (desc && 'value' in desc && !desc.writable) {
              return false;
            }
            if (desc && !('value' in desc) &&
                typeof desc.set !== 'function') {
              return false;
            }
          }
          defineBoth(prop, {
            configurable: true, enumerable: true,
            writable: true, value: value
          });
          callFn(reflectDeleteProperty, o.Reflect,
            deletedForwarded, prop);
          var other = counterpart(prop);
          if (other) {
            callFn(reflectDeleteProperty, o.Reflect,
              deletedForwarded, other);
          }
          return true;
        },
        deleteProperty: function (t, prop) {
          if (constructing) {
            return callFn(reflectDeleteProperty, o.Reflect, t, prop);
          }
          if (!canRead()) throw securityError();
          /* A non-configurable property (top, window, document,
           * location) answers false, as a browser's delete does;
           * this strict code would throw deleting it directly,
           * and a strict caller throws on the false instead. */
          var ok;
          try {
            ok = callFn(reflectDeleteProperty, o.Reflect, t, prop);
          }
          catch (err) { return false; }
          if (ok) {
            var other = counterpart(prop);
            if (other) {
              try {
                callFn(reflectDeleteProperty, o.Reflect, t, other);
              }
              catch (err) { /* the named property stands deleted */ }
            }
            if (forwardWindow && !FACADE_MANAGED[prop] &&
                prop in forwardWindow) {
              deletedForwarded[prop] = true;
              if (other) deletedForwarded[other] = true;
              if (prop === 'eval') {
                deletedForwarded.$scramjet__eval = true;
              }
              if (prop === '$scramjet__eval') {
                deletedForwarded.eval = true;
              }
            }
          }
          return ok;
        },
        defineProperty: function (t, prop, descriptor) {
          if (constructing) {
            return reflectDefineProperty(t, prop, descriptor);
          }
          if (!canRead()) throw securityError();
          var defined = mirror(prop, function (key) {
            return reflectDefineProperty(t, key, descriptor);
          });
          if (defined) {
            callFn(reflectDeleteProperty, o.Reflect,
            deletedForwarded, prop);
            var other = counterpart(prop);
            if (other) {
            callFn(reflectDeleteProperty, o.Reflect,
              deletedForwarded, other);
          }
          }
          return defined;
        }
      });
      return {
        facade: facade,
        done: function () { constructing = false; }
      };
    }

    function defineFacade(facade, loc, assign, closed, name, opener) {
      var locationGetter = facadeFunction(function () {
        return loc;
      }, 'get location');
      var locationSetter = facadeFunction(function (value) {
        assign(value);
      }, 'set location');
      // Rewritten page scripts read location through Scramjet's property
      // mapping; answer that name with the same facade location so no
      // foreign-realm location object is substituted.
      listForEach(['location', '$scramjet__location'], function (key) {
        objectDefineProperty(facade, key, {
          get: locationGetter, set: locationSetter,
          enumerable: true
        });
      });
      defineFacadeGetter(facade, 'closed',
        facadeFunction(closed, 'get closed'), true);
      objectDefineProperty(facade, 'name', {
        get: facadeFunction(name.get, 'get name'),
        set: facadeFunction(name.set, 'set name'),
        enumerable: true,
        configurable: true
      });
      /* A frame facade's opener is null; a window.open handle's
       * is the document that opened it, as a browser answers. */
      var openerGetter = facadeFunction(opener ||
        function () { return null; }, 'get opener');
      listForEach(['opener', '$scramjet__opener'], function (key) {
        defineFacadeGetter(facade, key, openerGetter, true);
      });
      defineFacadeGetter(facade, 'self',
        facadeFunction(function () { return facade; },
          'get self'), true);
      defineFacadeGetter(facade, 'window',
        facadeFunction(function () { return facade; },
          'get window'), false);
      /* A facade's frame element is not handed out: null, as a
       * cross-origin window answers, and the descriptor route
       * answers the same null. */
      defineFacadeGetter(facade, 'frameElement',
        facadeFunction(function () { return null; },
          'get frameElement'), true);
      /* The vendor judge answers a facade as it stands, never
       * facading a facade. */
      objectDefineProperty(facade, '__yoroxyFacade', { value: true });
      var framesGetter = facadeFunction(function () {
        return facade;
      }, 'get frames');
      listForEach(['frames', '$scramjet__frames'], function (key) {
        defineFacadeGetter(facade, key, framesGetter, true);
      });
      /* Cross-origin window surface: document and storage access
       * throw, as a browser's do. wrapWindow redefines these where
       * this document may read the real ones. */
      /* Document stands configurable here so wrapWindow can
       * redefine it with the reading getter; the redefinition
       * and the handle path below settle it non-configurable,
       * as a browser's document stands. */
      listForEach(['document', 'localStorage', 'sessionStorage', 'history',
       '$scramjet__history'], function (key) {
        defineFacadeGetter(facade, key,
          facadeFunction(function () {
            throw securityError();
          }, 'get ' + (FACADE_RAW[key] || key)), true);
      });
    }

    /* Handle facades by the real window of the tab behind them:
     * a message from that tab names the same facade window.open
     * answered (or window.opener stands as), so a recipient's
     * event.source === popup check holds as it does in a
     * browser. The vendor judge asks here before judging a
     * window itself, same-origin included, where it would
     * otherwise answer the real window. A pooled frame window
     * reused for another tab answers no stale facade: the
     * registration stands only while the window stands in the
     * tab it was registered for, or in no tab (the popup has
     * closed and its frame is pooled, and a handler reading
     * event.source after that close still names the handle). */
    var handleFacades = new NativeWeakMap();
    function handleWindowOf(handle) {
      try {
        return {
          win: callHost(function () { return handle.__yoroxyWindow; },
            null, []),
          tabId: callHost(function () { return handle.__yoroxyTabId; },
            null, [])
        };
      } catch (err) {
        return null;
      }
    }
    function registerHandleFacade(info, facade) {
      if (!info || !info.win ||
          (typeof info.win !== 'object' &&
           typeof info.win !== 'function')) return;
      stateSet(handleFacades, info.win, { facade: facade, tabId: info.tabId });
    }
    function handleFacadeFor(w) {
      if (!w || (typeof w !== 'object' && typeof w !== 'function')) {
        return null;
      }
      var entry = stateGet(handleFacades, w);
      if (!entry) return null;
      try {
        var now = tabIdOfWindow(w);
        if (now && entry.tabId && NativeString(now) !== NativeString(entry.tabId)) {
          return null;
        }
      } catch (err) { /* the registered facade stands */ }
      return entry.facade;
    }
    /* The recipient's real origin for the vendor postMessage
     * judge, read from the document in the tab now through the
     * shell handle: a sandbox-opaque recipient is "null", an
     * about:blank one stands on blankOrigin (the opener's, for
     * a popup it opened; none is named for an opener tab), and
     * a tab with no positively identified document is "null",
     * so an exact targetOrigin fails closed and only '*'
     * reaches the shell guard's own judgement. */
    function handleRealOrigin(handle, blankOrigin) {
      try {
        var info = handleWindowOf(handle);
        if (info && info.win && boot.isSandboxOpaque &&
            callHost(boot.isSandboxOpaque, null, [info.win])) {
          return 'null';
        }
        var receiver = callHost(
          function () { return handle.__yoroxyReceiverOrigin; },
          null, []);
        if (receiver === 'blank') return blankOrigin || 'null';
        return typeof receiver === 'string' && receiver
          ? receiver : 'null';
      } catch (err) {
        return 'null';
      }
    }
    /* Deliver through a shell handle (a window.open result or
     * window.opener). A rewritten call arrives enveloped by the
     * vendor wrappostmessage, judged there against the
     * recipient's real origin, with the targetOrigin the page
     * named carried in the envelope: the envelope stands as the
     * message, so the recipient reads this document's origin
     * and source, and the shell guard judges the named target
     * against the document actually in the tab. A direct call
     * is enveloped through the same vendor route. An exact
     * target naming this document's own origin, to a popup
     * still on about:blank, is the guard's '/' form: the blank
     * document stands on this origin, and the guard delivers
     * a blank receiver only under '*' or '/'. */
    function postToHandle(handle, facade, message, targetOrigin,
        transfer) {
      function guardTarget(target) {
        try {
          if (typeof target === 'string' && target !== '*' &&
              target !== '/' &&
              callHost(function () {
                return handle.__yoroxyReceiverOrigin;
              }, null, []) === 'blank') {
            var cur = currentRealUrl();
            if (cur && originOf(target) === cur.origin) return '/';
          }
        } catch (err) { /* the named target stands */ }
        return target;
      }
      if (isRegisteredEnvelope(message)) {
        if (transfer === undefined && targetOrigin &&
            typeof targetOrigin === 'object') {
          transfer = targetOrigin.transfer;
        }
        handlePostMessage(handle, message,
          guardTarget(message.$scramjet$targetOrigin), transfer);
        return;
      }
      if (typeof nativeWrapPostMessage === 'function') {
        try {
          nativeWrapPostMessage(facade)
            .postMessage(message, targetOrigin, transfer);
        } catch (err) { throw pageError(err); }
        return;
      }
      var target = targetOrigin;
      if (target && typeof target === 'object') {
        if (transfer === undefined) transfer = target.transfer;
        target = target.targetOrigin;
      }
      if (target !== undefined && typeof target !== 'string') {
        throw pageError(new NativeTypeError('targetOrigin must be a string'));
      }
      handlePostMessage(handle, message, guardTarget(target),
        transfer);
    }

    /* Facade for a real frame of this tab (_self / _top / _parent / named). */
    var wrappedWindows = new NativeWeakMap();
    /* A child frame of another tab, reached through that tab's
     * handle facade: the frame facade below stands for it, with
     * its parent and top answering the handle facade (and, for
     * a deeper frame, the parent frame's facade and the handle
     * facade), never the other tab's real windows. The context
     * stands by the real window and the getters read it at
     * access time, so a facade first made on another route - a
     * message from the child, judged before the opener read
     * the child through the handle - takes the same parent and
     * top when the handle route names it, one object on both
     * routes. The vendor judge answers a frame of another tab
     * as the real window whatever its origin (measured: a
     * cross-origin popup child's document stood readable
     * through it), so no handle child stands judged there;
     * the facade's own origin judgement decides what reads. */
    var handleContexts = new NativeWeakMap();
    function judgeHandleChild(child, parentFacade, topFacade, tabId,
        parentRealUrl) {
      var standing = handleFacadeFor(child);
      if (standing) return standing;
      stateSet(handleContexts, child, {
        parent: parentFacade, top: topFacade, tabId: tabId,
        parentRealUrl: parentRealUrl
      });
      var facade = wrapWindow(child);
      registerHandleFacade({ win: child, tabId: tabId }, facade);
      return facade;
    }
    function wrapWindow(w) {
      var handleFacade = handleFacadeFor(w);
      if (handleFacade) return handleFacade;
      var existing = stateGet(wrappedWindows, w);
      if (existing) return existing;
      /* Indexed and named child-frame access (parent.frames[0],
       * parent.someName) answers the judged child window, as the
       * contentWindow trap does for the element route. */
      function childWindow(key) {
        try {
          var list = getFrames(w);
          for (var i = 0; i < list.length; i++) {
            var child = list[i];
            if (NativeString(i) === key || child.name === key) {
              var context = stateGet(handleContexts, w);
              return context
                ? judgeHandleChild(child, facade, context.top,
                    context.tabId, windowRealUrl)
                : judgeChild(child);
            }
          }
        } catch (err) { /* no child stands */ }
        return null;
      }
      var made = makeFacadeProxy(canRead, childWindow,
        function () { return getFrames(w); }, {
          ctor: function () { return w.Window; },
          proto: function () { return objectGetPrototypeOf(w); }
        }, w);
      var facade = made.facade;
      /* Whether this document may navigate w: itself and its
       * descendants always; the tab's top document only under
       * allow-top-navigation; an ancestor or sibling never under
       * any sandbox list, as a browser refuses those navigations
       * to a sandboxed document. Unrestricted, the location setter
       * stands cross-origin as a browser's does. */
      function canNavigate() {
        /* A handle child stands navigable only while it still
         * stands in the tab the handle names: a held facade
         * whose tab closed and whose element stands pooled or
         * reused navigates nothing, and a sandboxed document
         * navigates no frame of another tab, as it navigates
         * no sibling. */
        var context = stateGet(handleContexts, w);
        if (context && sandboxRestrictions.length) return false;
        var node = w;
        for (var depth = 0; node && depth < 32; depth++) {
          if (!context && node === o) return true;
          if (context && context.tabId != null &&
              NativeString(tabIdOfWindow(node)) ===
                NativeString(context.tabId)) return true;
          var parent;
          try { parent = getParent(node); } catch (err) { break; }
          if (!parent || parent === node) break;
          node = parent;
        }
        if (context) return false;
        if (w === tabTop && sandboxTopNavigationAllowed(false)) return true;
        return sandboxRestrictions.length === 0;
      }
      /* The real address this facade answers and judges by: a
       * frame of this tab decodes here, a handle child of
       * another tab decodes host side, and a blank or srcdoc
       * handle child stands on its parent document's address
       * for the origin judgement, as it stands on that
       * document's origin in a browser. */
      function windowRealUrl() {
        if (!stateGet(handleContexts, w)) return realUrlOf(w);
        var host = hostRealUrlOf ? hostRealUrlOf(w) : null;
        return host || 'about:blank';
      }
      function judgementUrl() {
        var context = stateGet(handleContexts, w);
        if (!context) return realUrlOf(w);
        var host = hostRealUrlOf ? hostRealUrlOf(w) : null;
        if (host) return host;
        try {
          if (context.parentRealUrl) {
            return context.parentRealUrl() || 'about:blank';
          }
        } catch (err) { /* the blank standing judges */ }
        return 'about:blank';
      }
      function canRead() {
        return stateGet(handleContexts, w)
          ? canReadWindow(w, judgementUrl()) : canReadWindow(w);
      }
      function navigationPrefix() {
        return stateGet(handleContexts, w) && hostFramePrefixOf
          ? hostFramePrefixOf(w) : null;
      }
      /* A data: / blob: document a descendant frame is
       * navigated to by its location - assign, href, the
       * location itself, a descriptor setter - stands
       * encoded whole under the frame prefix, as the
       * rewriting encodes the same address in a frame's src
       * (insertEncodedWhole judges the form): toAbsolute
       * answers null for it, so without this the navigation
       * stood dropped where a blank child's real window
       * once took it through the vendor location hook.
       * Only a descendant takes it: this document itself,
       * an ancestor and the tab's top keep the refusal a
       * data: / blob: tab stands under, and a form
       * insertEncodedWhole refuses - a data: type but
       * html/xhtml, a blob: naming no site or this app's
       * origin - stands dropped as it did. Answers whether
       * the value stood as such a document. */
      function navigateEncodedWhole(value, replaceIt) {
        var node = w;
        var descendant = false;
        for (var depth = 0; node && depth < 32; depth++) {
          var parent;
          try { parent = getParent(node); } catch (err) { break; }
          if (!parent || parent === node) break;
          if (parent === o) { descendant = true; break; }
          node = parent;
        }
        if (!descendant || !insertEncodedWhole('src', value)) {
          return false;
        }
        var origin = '';
        try {
          var appOrigin = getLocation(o).origin;
          if (appOrigin && appOrigin !== 'null') origin = appOrigin;
        } catch (err) { /* the path form stands */ }
        var target = origin + framePrefix +
          codecEncode(stringTrim(NativeString(value)));
        try {
          if (replaceIt && nativeReplace) nativeReplace(w, target);
          else if (nativeAssign) nativeAssign(w, target);
          else w.location.assign(target);
        } catch (err) { /* ignore */ }
        return true;
      }
      function assign(value) {
        if (!canNavigate()) return;
        if (isAboutBlank(value)) {
          try { nativeAssign(w, 'about:blank'); } catch (err) { /* ignore */ }
          return;
        }
        if (navigateEncodedWhole(value, false)) return;
        var abs = toAbsolute(value);
        if (!abs) return;
        try {
          var cur = new NativeURL(windowRealUrl());
          var next = new NativeURL(abs);
          if (next.hash && sameDocument(cur, next)) {
            if (bootSetHash) bootSetHash(w, next.hash);
            return;
          }
        } catch (err) { /* ignore */ }
        navigateWindow(w, abs, undefined, navigationPrefix());
      }
      function replace(value) {
        if (!canRead()) throw securityError();
        if (!canNavigate()) return;
        if (isAboutBlank(value)) {
          assign(value);
          return;
        }
        if (navigateEncodedWhole(value, true)) return;
        var abs = toAbsolute(value);
        if (!abs) return;
        if (w === tabTop && shell) {
          try { callShell('replaceNext', [w]); } catch (err) { /* ignore */ }
        }
        navigateWindow(w, abs, undefined, navigationPrefix());
      }
      var loc = makeLocation(
        function () { return windowRealUrl(); },
        assign,
        replace,
        function () {
          if (!canRead()) throw securityError();
          if (!canNavigate()) return;
          try { var l = getLocation(w); l.reload(); } catch (err) { /* ignore */ }
        },
        function (hash) {
          if (!canRead() || !canNavigate()) throw securityError();
          try { if (bootSetHash) bootSetHash(w, hash); } catch (err) { /* ignore */ }
        },
        canRead
      );
      defineFacade(facade, loc, assign,
        function () { try { return !!w.closed; } catch (err) { return true; } },
        {
          get: function () { try { return w.name || ''; } catch (err) { return ''; } },
          /* The same 200-character cap the shell registry applies to
           * a tab's window name, so a name set through a facade is
           * never retained at a length the registry would truncate. */
          set: function (value) {
            try { w.name = sliceOf(NativeString(value), 0, 200); } catch (err) { /* ignore */ }
            /* The rename moves the named property in this
             * document: sync its accessors as the set returns,
             * so the new name answers the facade, not the
             * native property. */
            syncFrameAccessors();
          }
        });
      var topGetter = facadeFunction(function () {
        var context = stateGet(handleContexts, w);
        return context ? context.top : judgeDirect(tabTop);
      }, 'get top');
      listForEach(['top', '$scramjet__top'], function (key) {
        defineFacadeGetter(facade, key, topGetter, false);
      });
      var parentGetter = facadeFunction(function () {
        var context = stateGet(handleContexts, w);
        if (context) return context.parent;
        if (w === tabTop) return judgeDirect(tabTop);
        try { return judgeDirect(getParent(w)); }
        catch (err) { return facade; }
      }, 'get parent');
      listForEach(['parent', '$scramjet__parent'], function (key) {
        defineFacadeGetter(facade, key, parentGetter, true);
      });
      defineFacadeGetter(facade, 'length',
        facadeFunction(function () {
          try { return getFrames(w).length; } catch (err) { return 0; }
        }, 'get length'), true);
      /* Document and storage stand where this document may read
       * them (same real origin, neither side sandbox-opaque);
       * history reads stand there too, its mutations gated like
       * navigation, so a sandboxed document cannot pushState or
       * hash-write an ancestor it may otherwise read. */
      listForEach([['document', false], ['localStorage', true],
       ['sessionStorage', true]], function (pair) {
        defineFacadeGetter(facade, pair[0],
          facadeFunction(function () {
            if (!canRead()) throw securityError();
            return w[pair[0]];
          }, 'get ' + pair[0]), pair[1]);
      });
      var historyFacade = {};
      listForEach(['length', 'state', 'scrollRestoration'], function (key) {
        objectDefineProperty(historyFacade, key, {
          get: facadeFunction(function () {
            return w.history[key];
          }, 'get ' + key),
          set: facadeFunction(function (value) {
            if (key === 'scrollRestoration') w.history[key] = value;
          }, 'set ' + key),
          enumerable: true,
          configurable: true
        });
      });
      listForEach(['pushState', 'replaceState', 'back', 'forward', 'go'], function (key) {
          historyFacade[key] = facadeFunction(function () {
            if (!canNavigate()) throw securityError();
            return applyFn(w.history[key], w.history, arguments);
          }, key);
        });
      listForEach(['history', '$scramjet__history'], function (key) {
        defineFacadeGetter(facade, key,
          facadeFunction(function () {
            if (!canRead()) throw securityError();
            return historyFacade;
          }, 'get history'), true);
      });
      facade.focus = facadeFunction(function () { try { w.focus(); } catch (err) { /* ignore */ } }, 'focus');
      facade.blur = facadeFunction(function () { try { w.blur(); } catch (err) { /* ignore */ } }, 'blur');
      facade.close = facadeFunction(function () {
        if (o === tabTop && w === tabTop && shell) {
          try { callShell('closeTabOf', [w]); } catch (err) { /* ignore */ }
        }
      }, 'close');
      facade.postMessage = facadeFunction(function (message, targetOrigin, transfer) {
        /* A rewritten call arrives already enveloped by the vendor
         * wrappostmessage (targetOrigin judged, source token
         * registered there): pass it through natively, or the
         * recipient would unwrap one layer and read the envelope
         * as its data. A direct call is enveloped here through
         * the same vendor route, so the recipient's event.source
         * names this document, judged, and a reply through it
         * reaches this document. */
        if (isRegisteredEnvelope(message)) {
          try { nativePostMessage(w, message, '*', transfer); }
          catch (err) { throw pageError(err); }
          return;
        }
        if (typeof nativeWrapPostMessage === 'function') {
          try {
            nativeWrapPostMessage(w)
              .postMessage(message, targetOrigin, transfer);
          } catch (err) { throw pageError(err); }
          return;
        }
        /* The frame's document lives on this app's origin, so a
         * targetOrigin naming the site origin is translated to it; one
         * naming any other site is dropped, as a browser would drop it. */
        var target = targetOrigin;
        if (target && typeof target === 'object') {
          if (transfer === undefined) transfer = target.transfer;
          target = target.targetOrigin;
        }
        if (target !== undefined && typeof target !== 'string') {
          throw pageError(new NativeTypeError('targetOrigin must be a string'));
        }
        if (target && target !== '*') {
          var real = windowRealUrl();
          var want = null;
          try {
            want = target === '/'
              ? (currentRealUrl() && currentRealUrl().origin)
              : originOf(target);
          } catch (err) { /* ignore */ }
          var actual = real === 'about:blank' ? null : originOf(real);
          if (!want || want !== actual) return;
          try { target = getLocation(o).origin; } catch (err) { return; }
        }
        try { nativePostMessage(w, message, target, transfer); } catch (err) { throw pageError(err); }
      }, 'postMessage');
      /* The vendor postMessage judge reads the recipient's real
       * origin through the registry (registerFacadeOrigin): its
       * location href throws for a sandbox-opaque sender, which
       * is exactly the sender whose targetOrigin naming the
       * embedder must still deliver. */
      registerFacadeOrigin(facade, function () {
        if (boot.isSandboxOpaque) {
          try {
            if (callHost(boot.isSandboxOpaque, null, [w])) return 'null';
          } catch (err) {
            /* As canReadWindow judges a failed sandbox read:
             * the opaque origin stands. */
            return 'null';
          }
        }
        var real = judgementUrl();
        return real === 'about:blank'
          ? (currentRealUrl() && currentRealUrl().origin) || 'null'
          : originOf(real) || 'null';
      });
      made.done();
      stateSet(wrappedWindows, w, facade);
      /* A pending child's facade stands registered against
       * its initial document, so that document's
       * defaultView answers the facade on every route -
       * the member read, Reflect and a descriptor getter
       * taken off the prototype alike - instead of the
       * real window a committed cross-origin document
       * would keep readable. This document's own facade
       * (its frames) registers nothing. */
      if (w !== o && boot.registerPendingFacade) {
        try {
          if (pendingUnreadable(w)) {
            callHost(boot.registerPendingFacade, null,
              [w, facade, w.document]);
          }
        } catch (err) { /* the facade stands unregistered */ }
      }
      return facade;
    }
    if (boot.registerWindowFacade) {
      try {
        callHost(boot.registerWindowFacade, null,
          [wrapWindow, handleFacadeFor, judgeWindowRoute]);
      }
      catch (err) { /* the vendor judge answers this window itself */ }
    }
    /* contentDocument answers the judged window's document
     * where this document may read it and null where it may
     * not: the vendor trap answers null for every facade,
     * a pending child's included, where its initial
     * document stands readable through the facade - a
     * blank child's contentDocument written into before
     * any navigation - as a browser answers it. The
     * vendor contentWindow getter stands called first, so
     * the child stands hooked and judged as that route
     * judges it, a sandboxed child's initial document
     * answering null through the facade's throwing
     * document. */
    install(function installContentDocument() {
      listForEach([o.HTMLIFrameElement, o.HTMLFrameElement,
        o.HTMLObjectElement, o.HTMLEmbedElement], function (ctor) {
          var proto = ctor && ctor.prototype;
          if (!proto) return;
          var cwDesc = objectGetOwnPropertyDescriptor(
            proto, 'contentWindow');
          var cdDesc = objectGetOwnPropertyDescriptor(
            proto, 'contentDocument');
          if (!cwDesc || typeof cwDesc.get !== 'function' ||
              !cdDesc || typeof cdDesc.get !== 'function') return;
          var vendorContentWindow = cwDesc.get;
          var getter = facadeFunction(function () {
            var judged = callFn(vendorContentWindow, this);
            if (!judged) return null;
            try { return judged.document; }
            catch (err) { return null; }
          }, 'get contentDocument');
          objectDefineProperty(proto, 'contentDocument', {
            get: getter,
            enumerable: cdDesc.enumerable,
            configurable: cdDesc.configurable
          });
        });
    });
    /* A document's defaultView answers the judged window:
     * this document's own window, or the pending facade
     * registered against its initial document where an
     * embedder holds one, and any other document's window
     * under the pending judgement of this document. The
     * prototype stands across navigations while the patch
     * installs per document, so the host keeps the native
     * getter the first install captured and the judgement
     * of the latest, and the getter installed first asks
     * the host each time. */
    install(function installDefaultView() {
      var proto = o.Document && o.Document.prototype;
      if (!proto || !boot.claimDefaultViewGetter ||
          !boot.defaultViewFor) return;
      var desc = objectGetOwnPropertyDescriptor(proto, 'defaultView');
      if (!desc || typeof desc.get !== 'function') return;
      var judge = function (realWin) {
        return realWin === o ? o : judgeWindowRoute(realWin);
      };
      var claimed = callHost(boot.claimDefaultViewGetter, null,
        [proto, desc.get, judge]);
      if (!claimed) return;
      var getter = facadeFunction(function () {
        return callHost(boot.defaultViewFor, null, [proto, this]);
      }, 'get defaultView');
      objectDefineProperty(proto, 'defaultView', {
        get: getter,
        enumerable: desc.enumerable,
        configurable: desc.configurable
      });
    });
    /* This window's replaceable properties (parent, frames)
     * stand under two names at once: the property itself, which
     * a bare identifier and a descriptor read, and the rewritten
     * name a member access reads. One claimed value stands
     * behind both accessors, so an assignment through either
     * name reads back through the other, a delete through
     * either name leaves both reading undefined (or the named
     * child a browser would resurface under that name), and a
     * later assignment claims the property again. Backup
     * accessors on the WindowProperties object - where a
     * browser's named properties stand - answer after a delete
     * of the own accessor, as the named accessors below do.
     * Bare frames is this window itself natively, so frames[0]
     * would name a child unjudged: the unclaimed value answers
     * the facade, whose indexed access judges each child. */
    var windowProperties = null;
    try { windowProperties = objectGetPrototypeOf(o); }
    catch (err) { /* no backup object stands */ }
    var frameAccessors = objectCreate(null);
    function ownDescriptor(obj, key) {
      try {
        return nativeDescriptor
          ? nativeDescriptor(obj, key)
          : objectGetOwnPropertyDescriptor(obj, key);
      } catch (err) { return undefined; }
    }
    function namedChildValue(key) {
      var getter = frameAccessors[key];
      return getter ? getter() : undefined;
    }
    /* A backup accessor on the WindowProperties object: not
     * enumerable, as a browser's named property stands. A
     * named child-frame accessor stands non-configurable: a
     * configurable one deleted (or redefined) by page script
     * resurfaces the browser's own named property in the same
     * task, the real child window with its document readable,
     * until the next sync. */
    function defineWindowProperty(key, get, set, configurable) {
      if (!windowProperties) return false;
      try {
        objectDefineProperty(windowProperties, key, {
          configurable: configurable !== false, enumerable: false,
          get: get, set: set
        });
        return true;
      } catch (err) { return false; }
    }
    /* Parent and frames are replaceable: one claimed state
     * stands behind the rewritten name, and behind frames
     * itself so bare frames answers the facade. Parent itself
     * keeps its native accessor: the controller inject walk
     * reads it in a child document to find the tab frame, and
     * a facade there breaks that walk (measured: the child's
     * parent then answers the child itself). An initial about
     * document gets no accessor either, for the same walk in
     * the document that replaces it. Deleting the rewritten
     * name leaves a WindowProperties backup answering the
     * named child, if any, as a browser resurfaces it. */
    function installOwnReplaceable(key, sjKey, initial, raw) {
      if (indexOfOf(documentURL(), 'about:') === 0) return;
      var state = { claimed: false, value: undefined };
      function getter() {
        var desc = ownDescriptor(o, key);
        if (desc && 'value' in desc) {
          if (!ownDescriptor(o, sjKey) && state.claimed &&
              state.value === desc.value) {
            return namedChildValue(key);
          }
          state.claimed = true;
          state.value = desc.value;
          return desc.value;
        }
        if (!desc || !ownDescriptor(o, sjKey)) {
          return namedChildValue(key);
        }
        return state.claimed ? state.value : initial();
      }
      function setter(value) {
        state.claimed = true;
        state.value = value;
        install();
      }
      var getFn = facadeFunction(getter, 'get ' + key);
      var setFn = facadeFunction(setter, 'set ' + key);
      function install() {
        listForEach((raw ? [[key, true], [sjKey, false]] : [[sjKey, false]]), function (pair) {
            var desc = ownDescriptor(o, pair[0]);
            if (desc && desc.get === getFn) return;
            try {
              objectDefineProperty(o, pair[0], {
                configurable: true, enumerable: pair[1],
                get: getFn, set: setFn
              });
            } catch (err) { /* the standing property answers */ }
          });
      }
      install();
      var backupGetter = facadeFunction(function () {
        return namedChildValue(key);
      }, 'get ' + key);
      listForEach([key, sjKey], function (name) {
        defineWindowProperty(name, backupGetter, setFn);
      });
    }
    installOwnReplaceable('parent', '$scramjet__parent', function () {
      if (isTabTop()) return o;
      try { return judgeDirect(getParent(o)); }
      catch (err) { return wrapWindow(o); }
    }, false);
    installOwnReplaceable('frames', '$scramjet__frames', function () {
      return wrapWindow(o);
    }, true);
    /* Top and location cannot be claimed or deleted in a
     * browser, so their rewritten names stand as own
     * non-configurable accessors here: a delete answers false,
     * as natively, instead of dropping a prototype property
     * and answering true. The top setter throws a TypeError
     * naming top itself; a setter cannot tell a strict caller
     * from a sloppy one (measured: the caller is null for a
     * strict script and a module alike), so the refusal throws
     * in sloppy code too, where a browser stays silent, rather
     * than naming the rewritten property in strict code. */
    try {
      objectDefineProperty(o, '$scramjet__top', {
        enumerable: false,
        get: facadeFunction(function () {
          return judgeDirect(tabTop);
        }, 'get top'),
        set: getterOnlySetter('top')
      });
    } catch (err) { /* the prototype accessor stands */ }
    try {
      var ownLocation = o.location;
      objectDefineProperty(o, '$scramjet__location', {
        enumerable: false,
        get: facadeFunction(function () { return ownLocation; },
          'get location'),
        set: facadeFunction(function (value) {
          ownLocation.href = value;
        }, 'set location')
      });
    } catch (err) { /* the prototype accessor stands */ }
    /* The vendor location carries no ancestorOrigins: it reads
     * undefined where a browser answers the ancestor origins
     * as a DOMStringList, an about: document's vendor location
     * included. Answer the list boot collected on
     * DOMStringList.prototype, so the constructor and
     * instanceof read as a browser's list does; length, item,
     * contains and the iterator stand as own properties
     * shadowing the prototype's, whose accessors refuse a
     * list with no native slots behind it. The indices carry
     * the native descriptor, and the list stays extensible,
     * as a browser's does. */
    try {
      var ownLocationForOrigins = o.location;
      var ancestorOrigins = arrayIsArray(boot.ancestorOrigins)
        ? sliceOf(boot.ancestorOrigins) : [];
      var listProto = o.DOMStringList && o.DOMStringList.prototype;
      var originList = listProto ? objectCreate(listProto) : {};
      objectDefineProperties(originList, {
        length: {
          get: facadeFunction(function () {
            return ancestorOrigins.length;
          }, 'get length'),
          enumerable: true,
          configurable: true
        },
        item: {
          value: facadeFunction(function (index) {
            return index >= 0 && index < ancestorOrigins.length
              ? ancestorOrigins[index] : null;
          }, 'item'),
          writable: true,
          enumerable: true,
          configurable: true
        },
        contains: {
          value: facadeFunction(function (origin) {
            return indexOfOf(ancestorOrigins, NativeString(origin)) !== -1;
          }, 'contains'),
          writable: true,
          enumerable: true,
          configurable: true
        }
      });
      listForEach(ancestorOrigins, function (origin, index) {
        objectDefineProperty(originList, index, {
          value: origin,
          writable: false,
          enumerable: true,
          configurable: true
        });
      });
      objectDefineProperty(originList, symbolIterator, {
        value: facadeFunction(function () {
          return ancestorOrigins[symbolIterator]();
        }, 'values'),
        writable: true,
        configurable: true
      });
      if (!listProto) {
        objectDefineProperty(originList, symbolToStringTag,
          { value: 'DOMStringList' });
      }
      objectDefineProperty(ownLocationForOrigins, 'ancestorOrigins', {
        enumerable: true,
        value: originList
      });
    } catch (err) { /* the standing list, where there is one, stands */ }
    /* document.referrer answers the referrer the plugin
     * judged for this document (boot.documentReferrer): the
     * vendor trap answers from a per-client history a
     * same-frame navigation does not carry across, so it
     * stands empty there. Another document of this realm (a
     * DOMParser or createHTMLDocument one) has no referrer,
     * as a browser answers for it. */
    try {
      var documentReferrer = typeof boot.documentReferrer === 'string'
        ? boot.documentReferrer : '';
      objectDefineProperty(o.Document.prototype, 'referrer', {
        configurable: true,
        enumerable: true,
        get: facadeFunction(function () {
          if (!NativeDocument || !(isInstanceOf(this, NativeDocument))) {
            throw new NativeTypeError('Illegal invocation');
          }
          return this === patchDocument ? documentReferrer : '';
        }, 'get referrer')
      });
    } catch (err) { /* the vendor trap stands */ }
    /* History is getter-only and deletable: the property and
     * its rewritten name stand or fall together. An initial
     * about document gets no accessor, as above. */
    install(function installOwnHistory() {
      if (indexOfOf(documentURL(), 'about:') === 0) return;
      var nativeHistory = null;
      try { nativeHistory = o.history; } catch (err) { /* none */ }
      function getter() {
        if (!ownDescriptor(o, 'history') ||
            !ownDescriptor(o, '$scramjet__history')) {
          return namedChildValue('history');
        }
        return nativeHistory;
      }
      var getFn = facadeFunction(getter, 'get history');
      var setFn = getterOnlySetter('history');
      var pairs = [['history', true], ['$scramjet__history', false]];
      listForEach(pairs, function (pair) {
        try {
          objectDefineProperty(o, pair[0], {
            configurable: true, enumerable: pair[1],
            get: getFn, set: setFn
          });
        } catch (err) { /* the standing property answers */ }
      });
      if (windowProperties) {
        var backupGetter = facadeFunction(function () {
          return namedChildValue('history');
        }, 'get history');
        /* After the own accessor is deleted, an assignment
         * claims an own data property, as a browser answers
         * for a deleted getter-only property. */
        var backupSetter = facadeFunction(function (value) {
          listForEach(pairs, function (pair) {
            try {
              objectDefineProperty(o, pair[0], {
                configurable: true, enumerable: pair[1],
                writable: true, value: value
              });
            } catch (err) { /* the named property stands */ }
          });
        }, 'set history');
        listForEach(['history', '$scramjet__history'], function (key) {
          defineWindowProperty(key, backupGetter, backupSetter);
        });
      }
    });

    /* This window's own named child-frame properties
     * (window.someName) answer the judged child, as frames[0]
     * does through the facade. Indexed properties cannot be
     * redefined on a Window, so window[0] stands native (see
     * SECURITY.md). The accessor stands on the
     * WindowProperties object, where a browser's named
     * property stands: it is not an own property, not in
     * Object.keys and not enumerable, an assignment to the
     * name claims an own data property over it as a page
     * global does over a named frame, and deleting that own
     * property - however it was made, by assignment,
     * defineProperty or a getter - leaves the accessor
     * answering the judged child again, never the real
     * window. A name the page already holds as an own
     * property keeps that property; the accessor stands
     * behind it for the delete, as a browser resurfaces the
     * named child then. A name inherited from Window.prototype
     * or beyond (fetch, constructor), or already standing on
     * the WindowProperties object itself (TEMPORARY), is never
     * a named property in a browser and gets no accessor; the
     * named property itself also answers `in`, so that alone
     * cannot tell a collision from the child. The accessor
     * stands non-configurable (above), so it outlives the
     * child: once no child of that name stands, its getter
     * answers the browser's own named value for the name - an
     * element naming itself by id or name, judged where that
     * value is a window - or undefined, and the name stands
     * in `in` and in the WindowProperties descriptor for the
     * document's life (see SECURITY.md). */
    function syncFrameAccessors(extraNames) {
      var wanted = objectCreate(null);
      /* Names a markup insertion is about to bring in, seeded
       * by the insertion routes the browser itself performs
       * (execCommand insertHTML, a paste or drop): the child
       * stands in the document, and its input event fires,
       * before any observer or returning call could sync, so
       * the accessor stands judged from before the insertion
       * and its getter answers the child once it stands. */
      /* Only the seeded call passes names; the event and
       * observer registrations pass their own argument. */
      if (arrayIsArray(extraNames)) {
        listForEach(extraNames, function (name) {
          if (typeof name === 'string' && name) {
            wanted[name] = true;
          }
        });
      }
      try {
        var list = getFrames(o);
        for (var i = 0; i < list.length; i++) {
          if (list[i].name) wanted[list[i].name] = true;
        }
      } catch (err) { /* no frames to name */ }
      /* A frame element's name attribute can stand as a named
       * property apart from the child's own name: in Firefox,
       * renaming the attribute of a connected frame makes
       * window.<new name> answer the real child - its loaded
       * document and storage readable - where Chromium's
       * named property follows the child's name alone and the
       * renamed attribute names nothing. A name attribute
       * whose browser named value is a window therefore
       * stands wanted beside the child names, so its accessor
       * judges that value like any other; where the named
       * value is the element itself (object and embed answer
       * the element) or no named property stands, no accessor
       * is installed and the name keeps the browser's own
       * presence or absence. */
      try {
        var namedProto = windowProperties &&
          objectGetPrototypeOf(windowProperties);
        listForEach(['iframe', 'frame', 'object', 'embed'], function (tag) {
            var els = elementsByTag(patchDocument, tag);
            for (var i = 0; i < els.length; i++) {
              var attrName = callFn(getAttr, els[i], 'name');
              if (!attrName || wanted[attrName]) continue;
              var desc = namedProto &&
                ownDescriptor(namedProto, attrName);
              if (!desc || !('value' in desc)) continue;
              try {
                if (desc.value && desc.value.window === desc.value) {
                  wanted[attrName] = true;
                }
              } catch (err) { /* not a window value */ }
            }
          });
      } catch (err) { /* the child names above stand */ }
      listForEach(objectKeys(frameAccessors), function (key) {
        if (!wanted[key]) {
          var desc = windowProperties &&
            ownDescriptor(windowProperties, key);
          if (desc && desc.get === frameAccessors[key]) {
            try { delete windowProperties[key]; }
            catch (err) { /* it stands */ }
          }
          /* The non-configurable accessor stands; its record
           * is kept only for the names a backup getter reads
           * through namedChildValue, so a child of that name
           * returning is answered there too. */
          var standing = windowProperties &&
            ownDescriptor(windowProperties, key);
          if (!standing || standing.get !== frameAccessors[key] ||
              (key !== 'parent' && key !== 'frames' &&
               key !== 'history')) {
            delete frameAccessors[key];
          }
        }
      });
      if (!windowProperties) return;
      listForEach(objectKeys(wanted), function (key) {
        var desc = ownDescriptor(windowProperties, key);
        if (frameAccessors[key] && desc &&
            desc.get === frameAccessors[key]) return;
        if (!frameAccessors[key]) {
          if (desc && key !== 'parent' && key !== 'frames' &&
              key !== 'history') return;
          /* A name standing as an own property beyond
           * Window.prototype (addEventListener on
           * EventTarget.prototype, toString on
           * Object.prototype) is inherited, never named, in a
           * browser. The `in` operator cannot judge this: the
           * named property itself answers it on every object
           * in the chain, and Window.prototype itself carries
           * the named descriptor, so the walk starts past it. */
          var proto = objectGetPrototypeOf(
            objectGetPrototypeOf(windowProperties));
          var inherited = false;
          while (proto && !inherited) {
            inherited = !!ownDescriptor(proto, key);
            proto = objectGetPrototypeOf(proto);
          }
          if (inherited) return;
        }
        var getter = frameAccessors[key] ||
          facadeFunction(function () {
            try {
              var list = getFrames(o);
              for (var i = 0; i < list.length; i++) {
                if (list[i].name === key) {
                  return judgeChild(list[i]);
                }
              }
            } catch (err) { /* the named value below stands */ }
            /* No child of this name stands: the browser's own
             * named descriptor on Window.prototype answers -
             * an element naming itself by id or name - judged
             * where that value is a window, so no route here
             * hands back a real child window either. */
            if (key === 'parent' || key === 'frames' ||
                key === 'history') return undefined;
            var proto = windowProperties &&
              objectGetPrototypeOf(windowProperties);
            var desc = proto && ownDescriptor(proto, key);
            if (desc && 'value' in desc) {
              var value = desc.value;
              try {
                if (value && value.window === value) {
                  return judgeChild(value);
                }
              } catch (err) { /* the value stands as it is */ }
              return value;
            }
            return undefined;
          }, 'get');
        var setter = facadeFunction(function (value) {
          try {
            objectDefineProperty(o, key, {
              configurable: true, enumerable: true,
              writable: true, value: value
            });
          } catch (err) { /* the assignment stands refused */ }
        }, 'set');
        if (defineWindowProperty(key, getter, setter, false)) {
          frameAccessors[key] = getter;
        }
      });
    }
    install(function () { syncFrameAccessors(); });
    try {
      new NativeMutationObserver(function () { syncFrameAccessors(); })
        .observe(patchDocument, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ['name']
        });
    } catch (err) { /* the load-time sync below stands */ }
    callFn(nativeAddEventListener, o, 'DOMContentLoaded', syncFrameAccessors);
    /* The observer answers after the inserting script, so a
     * named child probed in the same script that inserted it -
     * still on its initial document, before load - would meet
     * the native named property and hold the real window,
     * where contentWindow already answers the facade. The
     * insertion and naming routes therefore sync the
     * accessors as they return, so the named property stands
     * judged from the insertion itself. The observer remains
     * the backstop for parser-inserted frames and removals.
     * A sync walks every child frame, so a route syncs only
     * where it can change the named set: an inserted node that
     * is or contains a frame element, markup that can carry
     * one, a replacement that can remove one while an accessor
     * stands, or the naming of a connected frame element.
     * document.write / writeln sync unconditionally: their
     * markup arrives in pieces a single call cannot judge.
     * A child renaming itself (window.name in the child, or a
     * facade name set here) changes the named set with no DOM
     * mutation in this document, so the child's patch reports
     * the rename to its parent document and this patch syncs
     * on that report. */
    callFn(nativeAddEventListener, o, 'yoroxy-frame-name', syncFrameAccessors);
    install(function syncFrameAccessorsOnInsert() {
      var FRAME_TAGS = {
        iframe: true, frame: true, object: true, embed: true
      };
      /* A fake node argument must meet the native validation,
       * not a getter of its own: a throw while judging whether
       * a call can change the named set answers "it can", the
       * native call then throws its own TypeError, and no sync
       * runs behind a failed call. */
      function isFrameElement(node) {
        return !!node && nodeTypeOf(node) === 1 &&
          !!FRAME_TAGS[stringToLowerCase(NativeString(localNameOf(node)))];
      }
      function containsFrame(node) {
        try {
          if (!node) return false;
          if (isFrameElement(node)) return true;
          var type = nodeTypeOf(node);
          if ((type === 1 || type === 9 || type === 11) &&
              firstElementChildOf(node)) {
            return queryAll(node, 'iframe,frame,object,embed').length > 0;
          }
          return false;
        } catch (err) { return true; }
      }
      /* A custom-element reaction running inside a native
       * insertion can insert a named frame elsewhere in the
       * document while the outer call is still on the stack:
       * the inner insertion's own sync then stands before the
       * child is in the frames list it judges from, and the
       * outer call's pre-insertion judgement saw no frame at
       * all, so neither sync installs the accessor and the
       * inserting script holds the real child window. The
       * routes below therefore re-judge after the native call
       * where a reaction can have run - a custom element, a
       * subtree that can hold one, a shadow host, markup
       * naming one - comparing the child frame names before
       * and after, and syncing where they moved or the
       * post-insertion tree now contains a frame. A leaf
       * insertion with no custom element in reach pays no
       * re-judgement; a subtree insertion pays the frame-name
       * walk (the child frames, usually none) beside the
       * containsFrame scan it already paid. */
      function frameNames() {
        try {
          var list = getFrames(o);
          var names = [];
          for (var i = 0; i < list.length; i++) {
            if (list[i].name) pushItem(names, list[i].name);
          }
          listSort(names);
          return jsonStringify(names);
        } catch (err) { return null; }
      }
      function isCustomElement(node) {
        var tag = localNameOf(node);
        return typeof tag === 'string' && indexOfOf(tag, '-') !== -1;
      }
      function markupHasCustom(value) {
        return typeof value === 'string' &&
          regexpTest(/<[a-z][a-z0-9._-]*-[a-z0-9._-]*[\s/>]/i, value);
      }
      function nodeMayTriggerReaction(node, includeSubtree) {
        if (!node || typeof node !== 'object') return false;
        if (isCustomElement(node)) return true;
        if (nodeTypeOf(node) === 1 && getShadowRoot(node)) return true;
        if (nodeTypeOf(node) === 2 && nativeOwnerElement) {
          try {
            return isCustomElement(callFn(nativeOwnerElement, node));
          } catch (err) { return false; }
        }
        return !!includeSubtree && !!firstElementChildOf(node);
      }
      function mayTriggerReaction(self, args, includeSelfSubtree) {
        if (nodeMayTriggerReaction(self, includeSelfSubtree)) {
          return true;
        }
        if (nativeCommonAncestor && self &&
            typeof self === 'object' && nodeTypeOf(self) === undefined) {
          try {
            var container = callFn(nativeCommonAncestor, self);
            if (nodeMayTriggerReaction(container, true)) return true;
          } catch (err) { /* not a range */ }
        }
        for (var i = 0; i < args.length; i++) {
          var arg = args[i];
          if (markupHasCustom(arg)) return true;
          if (nodeMayTriggerReaction(arg, true)) return true;
        }
        return false;
      }
      function argsContainFrame(args) {
        for (var i = 0; i < args.length; i++) {
          if (containsFrame(args[i])) return true;
        }
        return false;
      }
      function markupMayContainFrame(value) {
        /* A non-string markup value is stringified by the
         * native setter, once; judging it here would stringify
         * it a second time and could judge a different text
         * than the one that lands, so it syncs unconditionally
         * instead. */
        return typeof value !== 'string' ||
          regexpTest(/<(?:iframe|frame|object|embed)[\s/>]/i, value);
      }
      function anyAccessor() {
        return objectKeys(frameAccessors).length > 0;
      }
      function removalMayMatter(node) {
        return anyAccessor() && containsFrame(node);
      }
      /* A permission element an insertion route below puts
       * in a tree is taken off as the route returns, in the
       * inserting task itself: left to the embed / object
       * observer, it stands connected until the observer
       * reports, and the inserting script can click it or
       * name autolocate on it in between. A leaf node that
       * is no permission element pays no scan. */
      function scrubPermissionElements(args) {
        for (var i = 0; i < args.length; i++) {
          var node = args[i];
          try {
            var type = nodeTypeOf(node);
            if (!node || (type !== 1 && type !== 11)) continue;
            if (isPermissionElement(node)) {
              removeNode(node);
              continue;
            }
            if (!firstElementChildOf(node)) continue;
            var els = queryAll(node,
              'camera,microphone,geolocation,usermedia');
            for (var j = 0; j < els.length; j++) {
              if (isPermissionElement(els[j])) removeNode(els[j]);
            }
          } catch (err) { /* the observer backstop stands */ }
        }
      }
      function after(obj, key, needsSync, selfSubtree) {
        if (!obj) return;
        var nativeFn = obj[key];
        if (typeof nativeFn !== 'function') return;
        installWrapper(obj, key, function () {
          var sync = !needsSync || needsSync(this, arguments);
          var trigger = !sync &&
            mayTriggerReaction(this, arguments, selfSubtree);
          var namesBefore = trigger ? frameNames() : null;
          var result = applyFn(nativeFn, this, arguments);
          scrubPermissionElements(arguments);
          if (sync || (trigger &&
              ((needsSync && needsSync(this, arguments)) ||
               frameNames() !== namesBefore))) {
            syncFrameAccessors();
          }
          return result;
        }, nativeFn);
      }
      function afterSet(obj, key, needsSync) {
        if (!obj) return;
        var desc = objectGetOwnPropertyDescriptor(obj, key);
        if (!desc || typeof desc.set !== 'function' ||
            !desc.configurable) return;
        try {
          objectDefineProperty(obj, key, {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: facadeFunction(function (value) {
              var sync = !needsSync || needsSync(this, value);
              var trigger = !sync && (markupHasCustom(value) ||
                nodeMayTriggerReaction(this,
                  key === 'textContent' || key === 'innerText' ||
                  key === 'outerText'));
              var namesBefore = trigger ? frameNames() : null;
              callFn(desc.set, this, value);
              if (sync || (trigger &&
                  ((needsSync && needsSync(this, value)) ||
                   frameNames() !== namesBefore))) {
                syncFrameAccessors();
              }
            }, 'set ' + key)
          });
        } catch (err) { /* the native setter stands */ }
      }
      var inserted = function (self, args) {
        return argsContainFrame(args);
      };
      var replaced = function (self, args) {
        return argsContainFrame(args) || removalMayMatter(self);
      };
      var node = o.Node && o.Node.prototype;
      after(node, 'appendChild', function (self, args) {
        return containsFrame(args[0]);
      });
      after(node, 'insertBefore', function (self, args) {
        return containsFrame(args[0]);
      });
      after(node, 'replaceChild', function (self, args) {
        return containsFrame(args[0]) ||
          removalMayMatter(args[1]);
      });
      /* moveBefore moves a node whole, state and browsing
       * context included: a named frame moved in or out, and
       * a permission element moved in, stand as an insertion
       * and a removal do. Where the browser has no moveBefore
       * the wrapper installs nothing. */
      after(node, 'moveBefore', function (self, args) {
        return containsFrame(args[0]) ||
          removalMayMatter(args[0]);
      });
      /* Removal routes sync in the same task, so a removed
       * child's name is absent at once, not at the observer:
       * removeChild, the ChildNode remove on each prototype
       * that carries it, and the text replacements that drop
       * a subtree whole. Each syncs only where an accessor
       * stands and the removed node is or contains a frame
       * element, so an ordinary removal pays no sync. */
      after(node, 'removeChild', function (self, args) {
        return removalMayMatter(args[0]);
      });
      var element = o.Element && o.Element.prototype;
      listForEach([element, o.CharacterData && o.CharacterData.prototype,
       o.DocumentType && o.DocumentType.prototype], function (proto) {
          after(proto, 'remove', function (self) {
            return removalMayMatter(self);
          }, true);
        });
      listForEach([[node, 'textContent'],
       [o.HTMLElement && o.HTMLElement.prototype, 'innerText'],
       [o.HTMLElement && o.HTMLElement.prototype, 'outerText']], function (pair) {
          afterSet(pair[0], pair[1], function (self) {
            return removalMayMatter(self);
          });
        });
      listForEach(['deleteContents', 'extractContents'], function (key) {
        after(o.Range && o.Range.prototype, key, anyAccessor, true);
      });
      listForEach(['append', 'prepend', 'before', 'after'], function (key) { after(element, key, inserted); });
      listForEach(['replaceWith', 'replaceChildren'], function (key) {
          after(element, key, replaced, true);
        });
      after(element, 'insertAdjacentElement',
        function (self, args) { return containsFrame(args[1]); });
      after(element, 'insertAdjacentHTML',
        function (self, args) {
          return markupMayContainFrame(args[1]);
        });
      after(element, 'setHTMLUnsafe', function (self, args) {
        return markupMayContainFrame(args[0]) ||
          removalMayMatter(self);
      }, true);
      after(element, 'setHTML', function (self, args) {
        return markupMayContainFrame(args[0]) ||
          removalMayMatter(self);
      }, true);
      var fragment = o.DocumentFragment &&
        o.DocumentFragment.prototype;
      listForEach(['append', 'prepend'], function (key) { after(fragment, key, inserted); });
      after(fragment, 'replaceChildren', replaced, true);
      var characterData = o.CharacterData &&
        o.CharacterData.prototype;
      listForEach(['before', 'after'], function (key) {
          after(characterData, key, inserted);
        });
      after(characterData, 'replaceWith', replaced, true);
      var shadow = o.ShadowRoot && o.ShadowRoot.prototype;
      after(shadow, 'setHTMLUnsafe', function (self, args) {
        return markupMayContainFrame(args[0]);
      });
      after(shadow, 'setHTML', function (self, args) {
        return markupMayContainFrame(args[0]);
      });
      after(o.Range && o.Range.prototype, 'insertNode',
        function (self, args) { return containsFrame(args[0]); });
      after(o.Range && o.Range.prototype, 'surroundContents',
        function (self, args) { return containsFrame(args[0]); });
      var doc = o.Document && o.Document.prototype;
      listForEach(['write', 'writeln'], function (key) { after(doc, key, null); });
      listForEach(['append', 'prepend'], function (key) { after(doc, key, inserted); });
      after(doc, 'replaceChildren', replaced, true);
      var markupSet = function (self, value) {
        return markupMayContainFrame(value) ||
          removalMayMatter(self);
      };
      afterSet(element, 'innerHTML', markupSet);
      afterSet(element, 'outerHTML', markupSet);
      afterSet(shadow, 'innerHTML', function (self, value) {
        return markupMayContainFrame(value);
      });
      var connected = function (self) { return isConnectedOf(self); };
      listForEach([o.HTMLIFrameElement, o.HTMLFrameElement,
       o.HTMLObjectElement, o.HTMLEmbedElement], function (ctor) {
          afterSet(ctor && ctor.prototype, 'name', connected);
        });
      /* Naming by attribute: only the name attribute of a
       * connected frame element can make or unmake a named
       * property, so only that call syncs, on the setting and
       * the removing routes alike. A non-string name argument
       * is stringified by the native call, once; it syncs
       * without a second stringification here. */
      function afterAttribute(key, readName) {
        if (!element) return;
        var nativeFn = element[key];
        if (typeof nativeFn !== 'function') return;
        installWrapper(element, key, function () {
          var trigger = isCustomElement(this);
          var namesBefore = trigger ? frameNames() : null;
          var result = applyFn(nativeFn, this, arguments);
          var attrName = readName(arguments);
          if (((typeof attrName !== 'string' ||
                stringToLowerCase(attrName) === 'name') &&
              isFrameElement(this) && isConnectedOf(this)) ||
              (trigger && frameNames() !== namesBefore)) {
            syncFrameAccessors();
          }
          return result;
        }, nativeFn);
      }
      listForEach([['setAttribute', 0], ['setAttributeNS', 1],
       ['removeAttribute', 0], ['removeAttributeNS', 1],
       ['toggleAttribute', 0]], function (pair) {
          afterAttribute(pair[0], function (args) {
            return args[pair[1]];
          });
        });
      listForEach(['setAttributeNode', 'setAttributeNodeNS',
       'removeAttributeNode'], function (key) {
        afterAttribute(key, function (args) {
          try {
            return args[0] && nativeAttrName
              ? callFn(nativeAttrName, args[0]) : null;
          } catch (err) { return null; }
        });
      });
      var namedNodeMap = o.NamedNodeMap &&
        o.NamedNodeMap.prototype;
      listForEach(['setNamedItem', 'setNamedItemNS', 'removeNamedItem',
       'removeNamedItemNS'], function (key) {
        after(namedNodeMap, key, anyAccessor);
      });
    });

    /* Facade for the shell's handle on another tab. The handle and its
     * location stay inside these closures; only strings and booleans cross
     * back to the page. */
    var wrappedHandles = new NativeWeakMap();
    /* `asOpener` stands the facade as window.opener rather
     * than a window.open result: a blank opener document
     * names no origin of this document's. The shape is
     * otherwise the handle's whole shape, as a browser's
     * WindowProxy stands for opener and open result alike,
     * so the two are one object. Its own opener is the tab's
     * opener, asked of the shell at read time: which route
     * first wrapped the tab must not decide it - a popup's
     * opener read from the tab the popup opened names the
     * first tab, and an open result for a tab another tab
     * opened names that tab, never this document by
     * default. */
    function wrapHandle(handle, asOpener) {
      var existing = stateGet(wrappedHandles, handle);
      if (existing) return existing;
      /* Opening the same tab again answers the same facade, as
       * a browser answers the same WindowProxy: the earlier
       * handle stands for the same tab from this document. */
      var info = handleWindowOf(handle);
      if (info && info.win) {
        var standing = handleFacadeFor(info.win);
        if (standing) {
          stateSet(wrappedHandles, handle, standing);
          return standing;
        }
      }
      /* The tab's child frames stand enumerated as a frame
       * facade enumerates its window's: length, indexed and
       * named access answer the judged child, so a popup's
       * frames stand reachable from its opener as a browser
       * answers them. The tab window stands resolved at each
       * read through the handle, and only while it still
       * stands in the tab the handle names: a closed tab's
       * pooled element, reused for another tab, enumerates
       * nothing here, and neither does a tab standing on an
       * internal page, whose frames are the shell's own. */
      function handleChildren() {
        try {
          if (callHost(function () { return handle.closed; },
              null, [])) return null;
          if (!shellHref()) return null;
          var fresh = handleWindowOf(handle);
          if (!fresh || !fresh.win) return null;
          if (fresh.tabId != null &&
              NativeString(tabIdOfWindow(fresh.win)) !==
                NativeString(fresh.tabId)) return null;
          return { list: getFrames(fresh.win), tabId: fresh.tabId };
        } catch (err) { return null; }
      }
      function childFrames() {
        var found = handleChildren();
        return found ? found.list : [];
      }
      function childWindow(key) {
        try {
          var found = handleChildren();
          if (!found) return null;
          var list = found.list;
          for (var i = 0; i < list.length; i++) {
            var child = list[i];
            if (NativeString(i) === key || child.name === key) {
              return judgeHandleChild(child, facade, facade,
                found.tabId, shellHref);
            }
          }
        } catch (err) { /* no child stands */ }
        return null;
      }
      var made = makeFacadeProxy(function () {
        try { return canReadUrl(shellHref()); }
        catch (err) { return false; }
      }, childWindow, childFrames);
      var facade = made.facade;
      function shellLocation() { return getLocation(handle); }
      function shellHref() {
        var loc = shellLocation();
        return callHost(function () { return loc.href; }, null, []);
      }
      function assign(value) {
        if (isAboutBlank(value)) {
          var blank = shellLocation();
          callHost(blank.assign, blank, ['about:blank']);
          return;
        }
        var abs = toAbsolute(value);
        if (abs) {
          var loc = shellLocation();
          callHost(loc.assign, loc, [abs]);
        }
      }
      function replace(value) {
        if (isAboutBlank(value)) {
          var blank = shellLocation();
          callHost(blank.replace, blank, ['about:blank']);
          return;
        }
        var abs = toAbsolute(value);
        if (abs) {
          var loc = shellLocation();
          callHost(loc.replace, loc, [abs]);
        }
      }
      var loc = makeLocation(
        shellHref,
        assign,
        replace,
        function () {
          var loc = shellLocation();
          callHost(loc.reload, loc, []);
        },
        function (hash) {
          var cur = shellHref();
          if (cur && cur !== 'about:blank') {
            var u = new NativeURL(cur);
            u.hash = stringCharAt(hash, 0) === '#' ? hash : '#' + hash;
            assign(u.href);
          }
        },
        function () { return canReadUrl(shellHref()); }
      );
      function openerOfTab() {
        if (!info || !info.win || !shell ||
            typeof shell.openerHandle !== 'function') {
          return asOpener ? null : o;
        }
        var openerHandle;
        try {
          openerHandle = callShell('openerHandle', [info.win]);
        } catch (err) {
          return asOpener ? null : o;
        }
        if (!openerHandle ||
            typeof openerHandle.postMessage !== 'function') {
          return null;
        }
        var openerInfo = handleWindowOf(openerHandle);
        if (openerInfo && openerInfo.win === o) return o;
        if (openerInfo && openerInfo.win) {
          /* An opener standing as an ancestor of this
           * document is the window parent/top already answer,
           * in that route's one object. */
          try {
            var ancestor = o;
            while (ancestor.parent && ancestor.parent !== ancestor) {
              ancestor = ancestor.parent;
              if (ancestor === openerInfo.win) {
                return judgeDirect(ancestor);
              }
            }
          } catch (err) { /* the handle facade stands below */ }
        }
        return wrapHandle(openerHandle, true);
      }
      defineFacade(facade, loc, assign,
        function () { return !!callHost(function () { return handle.closed; }, null, []); },
        { get: function () { return callHost(function () { return handle.name; }, null, []) || ''; },
          set: function (value) { callHost(function () { handle.name = sliceOf(NativeString(value), 0, 200); }, null, []); } },
        openerOfTab);
      var documentDesc =
        objectGetOwnPropertyDescriptor(facade, 'document');
      if (documentDesc) {
        documentDesc.configurable = false;
        objectDefineProperty(facade, 'document', documentDesc);
      }
      listForEach([['top', false], ['$scramjet__top', false],
       ['parent', true], ['$scramjet__parent', true]], function (pair) {
          defineFacadeGetter(facade, pair[0],
            facadeFunction(function () { return facade; },
              'get ' + (FACADE_RAW[pair[0]] || pair[0])),
            pair[1]);
        });
      defineFacadeGetter(facade, 'length',
        facadeFunction(function () {
          try { return childFrames().length; } catch (err) { return 0; }
        }, 'get length'), true);
      facade.focus = facadeFunction(function () { callHost(handle.focus, handle, []); }, 'focus');
      facade.blur = facadeFunction(function () { callHost(handle.blur, handle, []); }, 'blur');
      facade.close = facadeFunction(function () { callHost(handle.close, handle, []); }, 'close');
      facade.postMessage = facadeFunction(function (message, targetOrigin, transfer) {
        postToHandle(handle, facade, message, targetOrigin, transfer);
      }, 'postMessage');
      /* The vendor postMessage judge reads the recipient's real
       * origin through the registry, as it does a frame facade's:
       * the document in the tab now, never the tab's pending
       * destination, so an exact targetOrigin naming the popup
       * delivers and one naming any other site does not. */
      registerFacadeOrigin(facade, function () {
        if (asOpener) return handleRealOrigin(handle, null);
        var cur = currentRealUrl();
        return handleRealOrigin(handle, cur && cur.origin);
      });
      made.done();
      registerHandleFacade(info, facade);
      stateSet(wrappedHandles, handle, facade);
      return facade;
    }

    /* window.open features: key[=value] entries separated by commas
     * and whitespace alike ('noopener noreferrer' is two entries).
     * A boolean feature is on unless its value is one of the false
     * forms a browser reads as off: 0, false or no. */
    function parseFeatures(features) {
      var out = { noopener: false, noreferrer: false };
      if (features == null) return out;
      listForEach(stringSplit(NativeString(features), /[\s,]+/), function (part) {
        var eq = indexOfOf(part, '=');
        var key = stringToLowerCase(stringTrim((eq === -1 ? part : sliceOf(part, 0, eq))));
        var value = eq === -1 ? null : stringToLowerCase(stringTrim(sliceOf(part, eq + 1)));
        if ((key === 'noopener' || key === 'noreferrer') &&
            value !== '0' && value !== 'false' && value !== 'no') {
          out[key] = true;
        }
      });
      if (out.noreferrer) out.noopener = true;
      return out;
    }

    install(function () {
      installWrapper(o, 'open', function (url, name, features) {
        var flags = parseFeatures(features);
        /* Only an omitted (undefined) argument takes the default:
         * null is the string "null", a relative address and a
         * context name, as a browser reads both arguments. An
         * empty address and an explicit about:blank are different
         * calls: the empty one only obtains the named context,
         * navigating nothing that already stands (a context it
         * creates starts blank), where about:blank navigates an
         * existing context there. The empty form crosses to the
         * shell as '' so the bridge keeps the two apart. */
        var urlText = url === undefined ? '' : NativeString(url);
        var emptyUrl = urlText === '';
        var blankUrl = isAboutBlank(urlText);
        var abs = emptyUrl || blankUrl ? 'about:blank' : toAbsolute(urlText);
        if (!abs) return null; // javascript:, data:, blob: ... are not supported

        var nameText = name === undefined ? '' : NativeString(name);
        var t = nameText === '' ? { kind: 'blank' } : parseTarget(nameText, false);

        if (t.kind === 'self' || t.kind === 'top' || t.kind === 'parent') {
          /* At the tab's top document _parent is the document itself; the
           * shell above it is never navigated or handed out. */
          var w = t.kind === 'top' ? tabTop
            : t.kind === 'parent' ? (isTabTop() ? o : getParent(o))
            : o;
          if (t.kind !== 'self' && !isTabTop() && opaqueNavigation()) return null;
          if (!isTabTop() &&
              (t.kind === 'top' ||
               (t.kind === 'parent' && getParent(o) === tabTop)) &&
              !sandboxTopNavigationAllowed(false)) return null;
          if (blankUrl) {
            try { nativeAssign(w, 'about:blank'); } catch (err) { /* ignore */ }
          } else if (!emptyUrl) {
            navigateWindow(w, abs,
              flags.noreferrer ? 'no-referrer' : null);
          }
          return wrapWindow(w);
        }
        if (opaqueNavigation()) return null;
        if (!shell) {
          if (!emptyUrl && !blankUrl) navigateWindow(o, abs);
          return null;
        }
        if (t.kind === 'named') {
          /* As with a link or form, noopener / noreferrer sever
           * only a context the call creates: a frame already
           * standing under the name is navigated as it stands. */
          var frame = findNavigableFrameByName(t.name);
          if (frame === tabTop && !isTabTop() &&
              !sandboxTopNavigationAllowed(false)) return null;
          if (frame) {
            if (blankUrl) {
              try { nativeAssign(frame, 'about:blank'); } catch (err) { /* ignore */ }
            } else if (!emptyUrl) {
              navigateWindow(frame, abs,
                flags.noreferrer ? 'no-referrer' : null);
            }
            return flags.noopener ? null : wrapWindow(frame);
          }
        }
        if (!sandboxPopupAllowed()) return null;
        var res = openInShell(emptyUrl ? '' : abs, true,
          t.kind === 'named' ? t.name : null, 'script', flags);
        if (flags.noopener) return null;
        return res && res.window ? wrapHandle(res.window) : null;
      });
    });

    var nativeClose = o.close;
    install(function () {
      installWrapper(o, 'close', function () {
        if (this === undefined || this === null || this === o) {
          /* Only the tab's top document may close the tab; a nested frame
           * closing itself does nothing. */
          if (shell && isTabTop()) {
            try { callShell('closeTabOf', [o]); } catch (err) { /* ignore */ }
          }
          return undefined;
        }
        return applyFn(nativeClose, this, arguments);
      });
    });

    /* ---- history.back / forward / go ----------------------------------- */
    // The tab's Back / Forward are the shell's own history, so the top
    // document's history traversal is routed there. go(0) is a reload and
    // stays native; nested frames keep native behaviour.
    function shellTraverse(that, delta) {
      if (that !== nativeOwnHistory || !isTabTop()) return false;
      if (!shell) return false;
      // A traversal the shell itself started runs natively. Once the
      // shell is involved the call never falls back to the native
      // history, whose entries are not the tab's shown history.
      try {
        if (callShell('consumeNativeTraverse', [o, delta])) {
          return false;
        }
      } catch (err) {
        return true;
      }
      try {
        callShell('traverse', [o, delta]);
      } catch (err) { /* the shell history stays authoritative */ }
      return true;
    }
    install(function () {
      if (!o.History || !o.History.prototype) return;
      var nativeBack = o.History.prototype.back;
      var nativeForward = o.History.prototype.forward;
      var nativeGo = o.History.prototype.go;
      /* A call whose `this` is not this document's history (an extracted
       * method, another frame's history) goes to the native method, which
       * applies its own brand check. */
      var back = function () {
        if (this !== nativeOwnHistory) return applyFn(nativeBack, this, arguments);
        if (shellTraverse(nativeOwnHistory, -1)) return undefined;
        return applyFn(nativeBack, nativeOwnHistory, arguments);
      };
      var forward = function () {
        if (this !== nativeOwnHistory) return applyFn(nativeForward, this, arguments);
        if (shellTraverse(nativeOwnHistory, 1)) return undefined;
        return applyFn(nativeForward, nativeOwnHistory, arguments);
      };
      var go = function (n) {
        if (this !== nativeOwnHistory) return applyFn(nativeGo, this, arguments);
        var delta = arguments.length ? NativeNumber(n) : 0;
        if (delta && nativeIsFinite(delta) && shellTraverse(nativeOwnHistory, mathTrunc(delta))) return undefined;
        return applyFn(nativeGo, nativeOwnHistory, arguments);
      };
      var nativePushState = o.History.prototype.pushState;
      var nativeReplaceState = o.History.prototype.replaceState;
      /* history.length counts the shell tab's entries, not the
       * frame's session history: a pooled frame carries the
       * entries of every tab it stood for before, and a restored
       * tab's entries stand in the shell alone. The shell answers
       * synchronously through the bridge; without it, or for a
       * receiver that is not this document's history (the native
       * getter brand-checks it), the native length stands. */
      var nativeLength = objectGetOwnPropertyDescriptor(
        o.History.prototype, 'length');
      if (nativeLength && nativeLength.get) {
        try {
          objectDefineProperty(o.History.prototype, 'length', {
            configurable: true,
            enumerable: nativeLength.enumerable,
            get: facadeFunction(function () {
              if (this !== nativeOwnHistory || !shell ||
                  typeof shell.historyLength !== 'function') {
                return callFn(nativeLength.get, this);
              }
              var length = callShell('historyLength', [o]);
              return typeof length === 'number'
                ? length : callFn(nativeLength.get, this);
            }, 'get length')
          });
        } catch (err) { /* the native length stands */ }
      }
      /* The report carries the address the call leaves and the
       * state it sets: a pushState while the document is still
       * loading is recorded against the entry the load itself
       * makes, which the shell has not recorded yet, and the
       * state is what a later traversal's popstate carries. */
      /* Whether a popstate dispatch is standing: a pushState /
       * replaceState from its handler is made from the entry the
       * traversal landed on, which the address it leaves cannot
       * always tell from the entry it left (the same address
       * twice). This listener is installed before page scripts
       * run, so it stands for the whole dispatch; the flag
       * clears on the next task, so a step queued by the
       * handler still counts as the handler's. */
      var inPopstate = false;
      function previousUrl() {
        var current = currentRealUrl();
        return current ? current.href : null;
      }
      /* The address this document last stood at, real and
       * proxied: a native step between entries whose real
       * addresses differ only in the fragment fires hashchange
       * in a browser, but the proxied forms differ in the
       * encoded address itself, so the browser fires none.
       * The missing event is queued here with the real
       * addresses. A step whose proxied forms differ only in
       * the fragment (a hash link's entries) gets the
       * browser's own hashchange, and a popstate the shell
       * dispatched itself is not trusted and gets none here:
       * the shell sends that hashchange itself. */
      var lastRealUrl = previousUrl();
      var lastProxiedUrl = null;
      try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
      function withoutHash(url) {
        if (!url) return url;
        var at = indexOfOf(url, '#');
        return at === -1 ? url : sliceOf(url, 0, at);
      }
      try {
        callFn(nativeAddEventListener, o, 'popstate', function (event) {
          inPopstate = true;
          callFn(nativeSetTimeout, o, function () { inPopstate = false; }, 0);
          var nowReal = previousUrl();
          var nowProxied = null;
          try { nowProxied = getLocation(o).href; } catch (err) { /* ignore */ }
          if (event.isTrusted && lastRealUrl && nowReal &&
              lastRealUrl !== nowReal &&
              withoutHash(lastRealUrl) === withoutHash(nowReal) &&
              withoutHash(lastProxiedUrl) !== withoutHash(nowProxied)) {
            var oldURL = lastRealUrl;
            var newURL = nowReal;
            callFn(nativeSetTimeout, o, function () {
              try {
                callFn(nativeDispatchEvent, o,
                  new NativeHashChangeEvent('hashchange',
                    { oldURL: oldURL, newURL: newURL }));
              } catch (err) { /* ignore */ }
            }, 0);
          }
          lastRealUrl = nowReal;
          lastProxiedUrl = nowProxied;
        });
        callFn(nativeAddEventListener, o, 'hashchange', function (event) {
          if (!event.isTrusted) return;
          lastRealUrl = previousUrl();
          try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
        });
      } catch (err) { /* ignore */ }
      function noteHistory(type, previous) {
        if (!isTabTop() || !shell) return;
        var state = null;
        try { state = nativeOwnHistory.state; } catch (err) { /* ignore */ }
        try {
          callShell('noteHistory', [o, type, previous, state, inPopstate]);
        } catch (err) { /* ignore */ }
      }
      /* A pushState / replaceState URL is judged as a browser
       * judges it: resolved against the document base, and a
       * target on another origin than the document's (an
       * about: document standing on its embedder's), or one
       * that does not parse, throws the native SecurityError
       * instead of standing silently dropped. The judged
       * string is the one handed on, so a value answering
       * differently on a second read cannot pass as one
       * address and land as another; on an http(s) document
       * the resolved form is handed on, so an empty or
       * fragment-only URL under a base element lands where a
       * browser lands it. */
      function judgedHistoryArgs(method, args) {
        var out = callFn(arraySlice, args);
        if (out.length < 3 || out[2] === null || out[2] === undefined) {
          return out;
        }
        var raw = NativeString(out[2]);
        var current = currentRealUrl();
        /* A base read that throws falls back to the document's
         * own address, as toAbsolute falls back to the
         * address's own form: an absolute target still judges
         * against the document origin, and a relative one
         * resolves against the document where the base element
         * it cannot read might have pointed elsewhere. */
        var base = safeDocumentBaseURI() ||
          (current ? current.href : null);
        if ((!base || !regexpTest(/^https?:\/\//i, base)) &&
            boot.documentBaseUrl) {
          base = boot.documentBaseUrl;
        }
        var docOrigin = current && regexpTest(/^https?:$/, current.protocol)
          ? current.origin : originOf(boot.documentBaseUrl || base);
        var target = null;
        try {
          target = base ? new NativeURL(raw, base)
            : new NativeURL(toAbsolute(raw) || raw);
        } catch (err) { /* judged below */ }
        if (!target || (docOrigin && target.origin !== docOrigin)) {
          var message = 'Failed to execute \'' + method +
            '\' on \'History\': A history state object with URL \'' +
            (target ? target.href : raw) +
            '\' cannot be created in a document with origin \'' +
            (docOrigin || 'null') + '\' and URL \'' +
            (current ? current.href : base) + '\'.';
          try {
            throw new NativeDOMException(message, 'SecurityError');
          } catch (err) {
            if (err && err.name === 'SecurityError') throw err;
            var fallback = new NativeError(message);
            fallback.name = 'SecurityError';
            throw fallback;
          }
        }
        out[2] = current && regexpTest(/^https?:$/, current.protocol)
          ? target.href : raw;
        return out;
      }
      o.History.prototype.pushState = function () {
        var previous = this === nativeOwnHistory ? previousUrl() : null;
        var args = this === nativeOwnHistory
          ? judgedHistoryArgs('pushState', arguments) : arguments;
        var result = applyFn(nativePushState, this, args);
        if (this === nativeOwnHistory) {
          lastRealUrl = previousUrl();
          try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
          noteHistory('push', previous);
        }
        return result;
      };
      o.History.prototype.replaceState = function () {
        var previous = this === nativeOwnHistory ? previousUrl() : null;
        var args = this === nativeOwnHistory
          ? judgedHistoryArgs('replaceState', arguments) : arguments;
        var result = applyFn(nativeReplaceState, this, args);
        if (this === nativeOwnHistory) {
          lastRealUrl = previousUrl();
          try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
          noteHistory('replace', previous);
        }
        return result;
      };
      /* The replacements carry the native name and length, so page
       * scripts inspecting them see the usual shape. */
      listForEach([[back, nativeBack], [forward, nativeForward], [go, nativeGo],
       [o.History.prototype.pushState, nativePushState],
       [o.History.prototype.replaceState, nativeReplaceState]
      ], function (pair) {
        try {
          objectDefineProperty(pair[0], 'name', { value: pair[1].name, configurable: true });
          objectDefineProperty(pair[0], 'length', { value: pair[1].length, configurable: true });
        } catch (err) { /* ignore */ }
      });
      o.History.prototype.back = back;
      o.History.prototype.forward = forward;
      o.History.prototype.go = go;
      /* A document loaded onto a history entry with a state (a
       * step across documents, a duplicate, a reopen) begins
       * with that state, before page scripts read it. The
       * native call is used directly, so no report is made of
       * the shell's own restoration. */
      if (isTabTop() && shell) {
        try {
          var current = previousUrl();
          var initial = current &&
            callShell('initialHistoryState', [o, current]);
          if (initial && 'state' in initial) {
            callFn(nativeReplaceState, nativeOwnHistory, initial.state, '');
          }
        } catch (err) { /* ignore */ }
      }
    });

    /* ---- worker WebSocket relay ---------------------------------------- */
    // A worker the page starts has no transport of its own: its
    // WebSockets are relayed over a MessagePort transferred to it
    // here, and opened with this document's WebSocket, so they
    // carry the destination site's cookies exactly as a WebSocket
    // the page itself opens. The worker side is the transport in
    // the worker inject script (controller.api.js); it intercepts
    // the port message before the site's handlers, so the site
    // sees only its own messages, and it accepts the port only
    // with the shell's transport token (boot.workerTransportToken,
    // minted per shell window and never handed to the page), so a
    // page posting its own port with the same shape cannot take
    // the relay over. Headers the worker's client named are not
    // forwarded: this document's WebSocket sets its own.
    // A worker script from another origin is refused as a
    // browser refuses it, dedicated and shared alike, a blob:
    // script naming another origin included; a data: script
    // stands, as it does in a browser. Relayed
    // sockets close with the worker: terminate, the shared
    // port's close, and the worker's own self.close (which the
    // inject script reports over the relay port) all close them.
    install(function workerTransportRelay() {
      if (!o.MessageChannel || !o.WebSocket) return;
      /* The transport message carries the shell's token and
       * the relay port, and every call that hands it over -
       * the channel's ports, the worker's or shared port's
       * postMessage - is the captured native, taken before
       * page scripts run: a page replacing
       * Worker.prototype.postMessage (or the MessagePort one,
       * or the SharedWorker port getter) otherwise stands in
       * the hand-over and takes the token and the port for
       * itself. The relay's own port and socket calls stand
       * on captured natives for the same reason. */
      var NativeMessageChannel = o.MessageChannel;
      var NativeWebSocket = o.WebSocket;
      var nativePortPostMessage =
        o.MessagePort.prototype.postMessage;
      var nativePortClose = o.MessagePort.prototype.close;
      var nativePortStart = o.MessagePort.prototype.start;
      var nativePortOnmessage = objectGetOwnPropertyDescriptor(
        o.MessagePort.prototype, 'onmessage');
      var nativeChannelPort1 = nativeGetter(
        o.MessageChannel.prototype, 'port1');
      var nativeChannelPort2 = nativeGetter(
        o.MessageChannel.prototype, 'port2');
      var nativeWsClose = o.WebSocket.prototype.close;
      var nativeWsSend = o.WebSocket.prototype.send;
      var nativeWsBinaryType = objectGetOwnPropertyDescriptor(
        o.WebSocket.prototype, 'binaryType');
      var nativeWorkerTerminate = o.Worker
        ? o.Worker.prototype.terminate : null;
      var nativePortProto = o.MessagePort &&
        o.MessagePort.prototype;
      var nativeWorkerProto = o.Worker && o.Worker.prototype;
      function portPost(port, message, transfer) {
        return boot.nativePortPostMessage
          ? callHost(boot.nativePortPostMessage, null,
              [port, message, transfer])
          : callFn(nativePortPostMessage, port, message, transfer);
      }
      function portClose(port) {
        return boot.nativePortClose
          ? callHost(boot.nativePortClose, null, [port])
          : callFn(nativePortClose, port);
      }
      function portStart(port) {
        return boot.nativePortStart
          ? callHost(boot.nativePortStart, null, [port])
          : nativePortStart && callFn(nativePortStart, port);
      }
      /* The socket stands as the constructor answered it,
       * and the captured prototype methods answer for that
       * form; the port above stands real, so its calls take
       * the boot natives instead. */
      function wsClose(ws, code, reason) {
        return callFn(nativeWsClose, ws, code, reason);
      }
      function wsSend(ws, data) {
        return callFn(nativeWsSend, ws, data);
      }
      /* One worker's relayed sockets at once. The server caps
       * streams at 256 per connection; a relay past that could
       * only hold sockets the server refuses, so the connect is
       * refused here in the same shape as a failed handshake. */
      var MAX_RELAY_SOCKETS = 256;
      function relay(port) {
        var sockets = objectCreate(null);
        var count = 0;
        var closed = false;
        function fail(id) {
          try {
            portPost(port, { type: 'error', id: id });
            portPost(port, { type: 'close', id: id, code: 1006,
              reason: '', wasClean: false });
          } catch (err) { /* the port is gone */ }
        }
        /* The relay ends with this document, a shared worker's
         * port closing, or the worker terminating or closing
         * itself: the worker is told first, so a shared worker
         * drops this relay from its candidates, closes the
         * sockets it carried with word to the worker, and
         * relays the next socket through a creating document
         * that is still there instead of posting it into a
         * dead port. A pagehide into the back/forward cache
         * is not an ending - the document may come back with
         * its relay - so that one stands; a document taken
         * from the cache without a further pagehide leaves
         * its candidate standing, and the next socket is
         * posted to a port nobody answers. */
        var onPageHide = function (ev) {
          if (ev && ev.persisted) return;
          closeAll();
        };
        function closeAll() {
          if (closed) return;
          closed = true;
          try {
            callFn(nativeRemoveEventListener, o, 'pagehide', onPageHide);
          } catch (err) { /* ignore */ }
          try { portPost(port, { type: 'relayGone' }); }
          catch (err) { /* the port is gone */ }
          listForEach(objectKeys(sockets), function (id) {
            /* 1001, as the server sees when a worker is
             * terminated or closes itself, not a normal 1000. */
            try { wsClose(sockets[id], 1001); }
            catch (err) { /* closed */ }
          });
          sockets = objectCreate(null);
          count = 0;
          try { portClose(port); }
          catch (err) { /* closed */ }
        }
        var onRelayMessage = function (ev) {
          var m = ev.data;
          if (!m || typeof m !== 'object' || closed) return;
          if (m.type === 'shutdown') {
            closeAll();
            return;
          }
          if (typeof m.id !== 'number' || !nativeIsFinite(m.id) ||
              mathFloor(m.id) !== m.id || m.id < 1) return;
          if (m.type === 'connect') {
            var protocols = m.protocols;
            var protocolsOk = protocols === undefined ||
              typeof protocols === 'string' ||
              (arrayIsArray(protocols) && listEvery(protocols, function (protocol) {
                  return typeof protocol === 'string';
                }));
            if (typeof m.url !== 'string' || !protocolsOk ||
                sockets[m.id] || count >= MAX_RELAY_SOCKETS) {
              fail(m.id);
              return;
            }
            var ws;
            try {
              ws = new NativeWebSocket(m.url, protocols);
            } catch (err) {
              fail(m.id);
              return;
            }
            sockets[m.id] = ws;
            count++;
            if (nativeWsBinaryType && nativeWsBinaryType.set) {
              callFn(nativeWsBinaryType.set, ws, 'arraybuffer');
            }
            ws.onopen = function () {
              portPost(port, { type: 'open', id: m.id,
                protocol: ws.protocol, extensions: ws.extensions });
            };
            ws.onmessage = function (e) {
              var data = e.data;
              portPost(port, { type: 'message', id: m.id, data: data },
                isInstanceOf(data, NativeArrayBuffer) ? [data] : []);
            };
            ws.onerror = function () {
              portPost(port, { type: 'error', id: m.id });
            };
            ws.onclose = function (e) {
              if (sockets[m.id] === ws) {
                delete sockets[m.id];
                count--;
              }
              portPost(port, { type: 'close', id: m.id, code: e.code,
                reason: e.reason, wasClean: e.wasClean });
            };
          } else if (m.type === 'send') {
            var sending = sockets[m.id];
            if (sending) {
              try { wsSend(sending, m.data); }
              catch (err) { /* closed */ }
            }
          } else if (m.type === 'close') {
            var closing = sockets[m.id];
            if (closing) {
              try { wsClose(closing, m.code, m.reason); }
              catch (err) { /* closed */ }
            }
          }
        };
        if (nativePortOnmessage && nativePortOnmessage.set) {
          callFn(nativePortOnmessage.set, port, onRelayMessage);
        } else {
          port.onmessage = onRelayMessage;
        }
        portStart(port);
        try {
          callFn(nativeAddEventListener, o, 'pagehide', onPageHide);
        } catch (err) { /* the relay ends with the document unheard */ }
        return closeAll;
      }
      /* Closing the relay stands on the prototype, not on an
       * own property of the worker / port: an own terminate /
       * close is deleted in one statement, and the prototype's
       * called directly, and either left the relayed sockets
       * standing past the worker. The registry (boot, shared
       * by every install in the tab) names each relayed
       * worker / port's closers; the wrapper on a prototype
       * runs them for its receiver and otherwise stands as
       * the native method, brand check included. Both the
       * object's own prototype and this realm's stand wrapped:
       * a worker constructed through an earlier install of
       * the window stands on that realm's prototype, while a
       * page calling this realm's prototype method on it
       * names this one. A prototype of some other realm a
       * page reaches still answers natively. */
      var relayState = boot.workerRelayState;
      function registerRelay(obj, closeRelay, realmProto, method) {
        var list = stateGet(relayState.relays, obj);
        if (!list) {
          list = [];
          stateSet(relayState.relays, obj, list);
        }
        pushItem(list, closeRelay);
        listForEach([objectGetPrototypeOf(obj), realmProto], function (proto) {
            if (!proto || stateHas(relayState.patched, proto)) return;
            var native = method === 'terminate' &&
                nativeWorkerTerminate
              ? nativeWorkerTerminate
              : method === 'close'
                ? function () { return portClose(this); }
              : proto[method];
            if (typeof native !== 'function') return;
            var installed = installWrapper(proto, method,
              function () {
                var closers = stateGet(relayState.relays, this);
                if (closers) {
                  listForEach(sliceOf(closers), function (close) {
                    close();
                  });
                }
                return applyFn(native, this, arguments);
              });
            if (installed) stateAdd(relayState.patched, proto);
          });
      }
      /* The script address the page named, judged against the
       * document's real origin: another origin's script is the
       * SecurityError a browser throws, before any worker runs.
       * A blob: script is judged by the origin it names, as a
       * browser judges it: every blob here is held on the proxy
       * origin, so one naming another site would otherwise run
       * that site's script with its cookies. The judged string
       * itself, in the app-origin form below where that applies,
       * is handed to the constructor, never the value it came
       * from: a value answering differently on a second
       * conversion would pass the judgement as one address and
       * start the worker from another. */
      /* The document a worker script is judged against. A frame
       * hooked in its initial about:blank document can commit to a
       * real site while boot still names that first document; the
       * committed proxied address then stands, not the embedder the
       * frame was hooked under. Only a document with no committed
       * real address is the about: document boot collected, and it
       * stands on its embedder: its own address has no origin to
       * judge against (a srcdoc document's baseURI is
       * about:srcdoc), so the embedder address is the origin and
       * the base, as a browser resolves and judges there. A
       * sandboxed about: document keeps the standing judgement:
       * its origin is opaque, not its embedder's. */
      function workerJudgement() {
        var committed = null;
        try { committed = decodeProxied(getLocation(o).href); }
        catch (err) { /* no committed proxied address */ }
        if (committed && committed.protocol !== 'http:' &&
            committed.protocol !== 'https:') committed = null;
        var embedderBase = !committed && boot.aboutDocument &&
          !sandboxOpaqueDocument() && boot.documentBaseUrl
          ? boot.documentBaseUrl : null;
        return {
          embedderBase: embedderBase,
          here: committed || (embedderBase
            ? new NativeURL(embedderBase) : currentRealUrl())
        };
      }
      function checkWorkerScript(name, raw) {
        var text = NativeString(raw);
        if (regexpTest(/^data:/i, text)) return text;
        var judgement = workerJudgement();
        var embedderBase = judgement.embedderBase;
        var here = judgement.here;
        if (regexpTest(/^blob:/i, text)) {
          var embedded = blobEmbeddedOrigin(text);
          /* A sandbox-opaque document's own blob names "null",
           * the opaque origin it stands on, beside the site-named
           * form the vendor createObjectURL hands it. */
          var sandboxedNull = sandboxOpaqueDocument() &&
            embedded === 'null';
          if (here && embedded !== here.origin && !sandboxedNull) {
            throw new NativeDOMException(
              "Failed to construct '" + name + "': Script at '" +
              text + "' cannot be accessed from origin '" +
              here.origin + "'.", 'SecurityError');
          }
          return text;
        }
        var target;
        try {
          target = new NativeURL(text, embedderBase || documentBaseURI());
        } catch (err) {
          /* The base read failed, not necessarily the address:
           * an address naming its own host still judges on its
           * own form (toAbsolute), so a cross-origin worker is
           * refused however the page replaced the intrinsics
           * the base read answers through. A relative reference
           * whose base could not be read is refused too: left
           * standing, the constructor resolves it against the
           * real base - a base element naming another origin
           * included - unjudged. Only an address no parser
           * reads stands, for the constructor to refuse as a
           * browser refuses it. The price is a relative worker
           * in a document whose base read the page broke. */
          var abs = toAbsolute(text);
          if (abs) {
            target = new NativeURL(abs);
          } else {
            var readable = true;
            try { new NativeURL(text, 'https://a.invalid/'); }
            catch (err2) { readable = false; }
            if (!readable) return text;
            throw new NativeDOMException(
              "Failed to construct '" + name + "': Script at '" +
              text + "' cannot be accessed from origin '" +
              (here ? here.origin : 'null') + "'.", 'SecurityError');
          }
        }
        if (!here || !target) return text;
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
          return text;
        }
        if (target.origin !== here.origin) {
          throw new NativeDOMException(
            "Failed to construct '" + name + "': Script at '" +
            target.href + "' cannot be accessed from origin '" +
            here.origin + "'.", 'SecurityError');
        }
        return text;
      }
      /* The Worker constructor of the nearest ancestor document
       * that is not itself an about: document, or null. A blob:
       * worker an about: document starts cannot be constructed
       * there: the blob is held on the proxy origin and the
       * address names the embedder origin, which this
       * document's own constructor judges against its native
       * origin and refuses, where a browser runs it on the
       * embedder's origin. The embedder document's constructor
       * is the one that runs a blob: worker naming its origin,
       * and its own wrap, where it stands, carries the relay. */
      function embedderWorkerConstructor(name) {
        var node;
        try { node = getParent(o); } catch (err) { return null; }
        for (var i = 0; node && node !== o && i < 32; i++) {
          var href;
          try { href = getLocation(node).href; } catch (err) { break; }
          if (!regexpTest(/^about:/i, href || '')) {
            var ctor = null;
            try { ctor = node[name]; } catch (err) { /* none */ }
            return typeof ctor === 'function' && ctor !== o[name]
              ? ctor : null;
          }
          var parent;
          try { parent = getParent(node); } catch (err) { break; }
          if (!parent || parent === node) break;
          node = parent;
        }
        return null;
      }
      /* One slot per constructor for this window, shared by
       * every install in it through boot (the plugin holds it
       * weakly by window; the page never sees it). A frame
       * touched in its initial blank document installs the
       * patch there, and that install's wrap survives the
       * navigation under the committed document's own wrap, so
       * one construction passes through both. The outer wrap
       * judges and hands the address on; the inner one, seeing
       * the very address the outer wrap marked in the slot,
       * passes it through unjudged and without a second relay
       * instead of judging the handed-on form as a page naming
       * - which refused a cross-site frame's own blob worker
       * once the outer wrap had renamed it, and would relay
       * the transport twice where it did not refuse. The mark
       * names the exact address and stands only while the
       * outer construction runs, so a construction page code
       * starts from a getter during it is judged as its own
       * unless it names that same already-judged address. */
      var wrapState = boot.workerWrapState || null;
      function wrap(name, shared) {
        var Original = o[name];
        if (typeof Original !== 'function') return;
        var nativeWorkerPostMessage = shared
          ? null : Original.prototype.postMessage;
        var nativeSharedPort = shared
          ? nativeGetter(Original.prototype, 'port') : null;
        var slot = wrapState && wrapState[name] &&
          typeof wrapState[name] === 'object'
          ? wrapState[name] : null;
        var wrapped = new NativeProxy(Original, {
          construct: function (target, args, newTarget) {
            if (slot && slot.passThrough !== null &&
                args[0] === slot.passThrough) {
              slot.passThrough = null;
              return reflectConstruct(target, args, newTarget);
            }
            var judged = sliceOf(args);
            judged[0] = checkWorkerScript(name, args[0]);
            var judgement = workerJudgement();
            var delegated = judgement.embedderBase &&
              regexpTest(/^blob:/i, judged[0])
              ? embedderWorkerConstructor(name) : null;
            /* A site-named blob stands as the page named it:
             * the vendor rewrite takes it into proxied form
             * encoding that same site-named address, and the
             * controller fetches the blob it names. Renaming
             * it onto the app origin first encoded an
             * app-origin blob instead, which the controller
             * refuses as a fetch from its own origin, so every
             * blob worker failed to load. The one renaming is
             * a sandbox-opaque document's "null" form, which
             * no rewrite takes and no browser loads: it is
             * named for the site the document stands on, the
             * pathname - the blob's identity, and with it a
             * shared worker's instance - standing unchanged,
             * and the sandbox mark on the rewritten address
             * carries its opaque namespace as it does for the
             * site-named form the vendor createObjectURL hands
             * such a document. The about: delegation above
             * stands as it was, unconverted. */
            if (!delegated && !judgement.embedderBase &&
                judgement.here && sandboxOpaqueDocument() &&
                regexpTest(/^blob:null\//i, judged[0])) {
              judged[0] = 'blob:' + judgement.here.origin +
                sliceOf(judged[0], 'blob:null'.length);
            }
            var worker;
            if (slot && !delegated) slot.passThrough = judged[0];
            try {
              worker = reflectConstruct(
                delegated || target, judged, newTarget);
            } finally {
              if (slot) slot.passThrough = null;
            }
            if (delegated) return worker;
            try {
              var channel = new NativeMessageChannel();
              var port1 = callFn(nativeChannelPort1, channel);
              var port2 = callFn(nativeChannelPort2, channel);
              var closeRelay = relay(port1);
              var message = {
                __yoroxyWorkerTransport: boot.workerTransportToken || null
              };
              if (shared) {
                var sharedPort = callFn(nativeSharedPort, worker);
                portPost(sharedPort, message, [port2]);
                registerRelay(sharedPort, closeRelay,
                  nativePortProto, 'close');
              } else {
                if (boot.nativeWorkerPostMessage) {
                  callHost(boot.nativeWorkerPostMessage, null,
                    [worker, message, [port2]]);
                } else {
                  callFn(nativeWorkerPostMessage, worker, message,
                    [port2]);
                }
                registerRelay(worker, closeRelay,
                  nativeWorkerProto, 'terminate');
              }
            } catch (err) { /* the worker runs without the relay */ }
            /* A worker error's filename is the address the
             * browser holds the worker script under - the
             * proxied form, or the rewritten data: script it
             * runs as - never the site's own address a browser
             * answers, and its message names that same form
             * where a load failure spells the address out, an
             * importScripts failure in a blob worker included.
             * The wrap knows the address the page
             * named, resolved against this document's real
             * base, and stands it on the trusted error event
             * before the page's own handlers read it, the
             * message's proxied addresses put back to the real
             * ones they name; an event
             * the page itself dispatches keeps both. */
            try {
              var realBase = null;
              try {
                realBase = decodeProxied(documentBaseURI());
              } catch (err) { /* the judged base stands below */ }
              var realScript = new NativeURL(
                judged[0],
                (realBase || judgement.here || undefined) &&
                  (realBase || judgement.here).href).href;
              callFn(nativeAddEventListener, worker, 'error', function (event) {
                if (!event.isTrusted) return;
                try {
                  objectDefineProperty(event, 'filename', {
                    value: realScript, configurable: true
                  });
                } catch (err) { /* the filename stands as it was */ }
                try {
                  var message = realUrlInText(event.message);
                  if (message !== event.message) {
                    objectDefineProperty(event, 'message', {
                      value: message, configurable: true
                    });
                  }
                } catch (err) { /* the message stands as it was */ }
              });
            } catch (err) { /* the filename stands as it was */ }
            return worker;
          }
        });
        try { o[name] = wrapped; } catch (err) { /* ignore */ }
        if (o[name] !== wrapped) {
          try {
            objectDefineProperty(o, name,
              { value: wrapped, writable: true, configurable: true });
          } catch (err) { /* the constructor stays as it was */ }
        }
        if (o[name] === wrapped) stampConstructor(Original, wrapped);
      }
      wrap('Worker', false);
      wrap('SharedWorker', true);
    });

    /* A blob: address an about: document creates names its
     * embedder's origin in a browser, the origin the document
     * stands on; the vendor createObjectURL names "null"
     * there, as it does for a sandboxed document, and an
     * address in that form loads nothing and starts no
     * worker. Name the embedder origin boot collected, the
     * pathname standing as the vendor handed it out. A
     * sandboxed about: document keeps the "null" form, as a
     * browser names its blobs. The blob itself is held on
     * the proxy origin, so a fetch of the embedder-named
     * address is handed the proxy-origin form, the form the
     * browser holds it in; the address the page named stands
     * in its own reads. */
    install(function () {
      if (!boot.aboutDocument || sandboxOpaqueDocument() ||
          !boot.documentBaseUrl || !NativeURL) return;
      var baseOrigin = originOf(boot.documentBaseUrl);
      var nativeCreate = nativeCreateObjectURL;
      if (!baseOrigin || baseOrigin === 'null' ||
          typeof nativeCreate !== 'function') return;
      installWrapper(NativeURL, 'createObjectURL', function (blob) {
        var created = callFn(nativeCreate, this, blob);
        return typeof created === 'string' &&
          regexpTest(/^blob:null\//i, created)
          ? 'blob:' + baseOrigin + sliceOf(created, 'blob:null'.length)
          : created;
      });
      var nativeFetch = capturedFetch;
      if (typeof nativeFetch !== 'function') return;
      var aboutFetch = function (input, init) {
        var address = typeof input === 'string' ? input
          : input && typeof input.url === 'string' ? input.url
          : input && typeof input.href === 'string' ? input.href
          : null;
        if (address && blobEmbeddedOrigin(address) === baseOrigin) {
          var held = nativeBlobAddress(address);
          if (held) {
            if (typeof input === 'string' ||
                (input && typeof input.href === 'string' &&
                 typeof input.url !== 'string')) {
              return callFn(nativeFetch, this, held, init);
            }
            try {
              return callFn(nativeFetch, this,
                new NativeRequest(held, input), init);
            } catch (err) { /* the standing fetch judges it */ }
          }
        }
        return applyFn(nativeFetch, this, arguments);
      };
      if (installWrapper(o, 'fetch', aboutFetch)) {
        capturedFetch = aboutFetch;
      }
    });

    /* ---- meta refresh ---------------------------------------------------- */
    // Followed here instead of natively so the refresh replaces the current
    // history entry rather than adding one, in every frame: a nested
    // frame's refresh replaces that frame, as a browser's would. The
    // patch installs before the document is parsed, and a page may also
    // insert the meta from script after load, at any depth, or change
    // its attributes, so the whole document element subtree is watched
    // (child list and the two attributes). The vendor attribute table
    // takes a refresh-shaped meta content off the element by a null
    // rule on every setting path, the original kept only as its
    // encoded stash, so no refresh address stands in the document for
    // the browser to schedule natively; taking the meta over here is
    // what makes the navigation a replace. The first
    // valid refresh wins, as in a browser.
    install(function metaRefresh() {
      var done = false;
      var observer = null;
      var ATTRS = ['http-equiv', 'content',
        'scramjet-attr-http-equiv', 'scramjet-attr-content'];

      function attr(el, name) {
        if (nativeGetAttr) {
          var value = nativeGetAttr(el, name) ||
            nativeGetAttr(el, 'scramjet-attr-' + name);
          /* A scramjet-attr original is stored XOR-encoded (the
           * vendor patch in scramjet.js; stashDecode above). */
          value = stashDecode(value);
          return value;
        }
        return callFn(getAttr, el, name);
      }

      function disconnect() {
        if (observer) observer.disconnect();
      }

      /* True when this meta is the refresh that was taken over. A meta
       * that is not connected to the document schedules nothing: one
       * inserted and removed before the observer ran was withdrawn. */
      function take(meta) {
        if (!isConnectedOf(meta)) return false;
        var equiv = attr(meta, 'http-equiv');
        if (!equiv || stringToLowerCase(equiv) !== 'refresh') return false;
        var content = attr(meta, 'content') || '';
        /* "5", "5; url=/next", "0; http://example.com/" are all refreshes;
         * no URL means reload the current one. */
        var match = regexpExec(/^\s*(\d+(?:\.\d+)?)\s*(?:;\s*(?:url\s*=\s*)?(.+?))?\s*$/i, content);
        if (!match) return false;
        /* The stated delay stands; only the timer's own range caps it. */
        var delay = mathMin(nativeParseFloat(match[1]) || 0, 2147483);
        var rawUrl = match[2] ? stringReplace(match[2], /^['"]|['"]$/g, '') : null;
        /* The element comes off before the target is worked
         * out, not after: a failure in that work left the meta
         * standing with its native timer, navigating to the
         * address as written. Removed first, the same failure
         * schedules nothing. */
        try { removeNode(meta); } catch (err) { /* ignore */ }
        done = true;
        disconnect();
        var target = null;
        if (rawUrl) {
          // The stash original may itself stand in proxied form (the
          // markup Scramjet rewrote); unwrap it back to the real URL.
          var proxied = framePrefix && indexOfOf(rawUrl, framePrefix) >= 0
            ? sliceOf(rawUrl, indexOfOf(rawUrl, framePrefix) + framePrefix.length)
            : null;
          if (proxied) {
            /* The proxied form is the encoded URL, then any parameters
             * Scramjet appended as a query, then the fragment through
             * the codec after '#'. The fragment is decoded and rejoined
             * as the target's fragment; a '?' inside it is fragment
             * text, not the start of the query, so the split is at the
             * first '#' first and at the '?' before it. */
            var hashAt = indexOfOf(proxied, '#');
            var beforeHash = hashAt === -1 ? proxied : sliceOf(proxied, 0, hashAt);
            var frag = hashAt === -1 ? null : sliceOf(proxied, hashAt + 1);
            try {
              target = toAbsolute(codecDecode(stringSplit(beforeHash, '?')[0]) +
                (frag === null ? '' : '#' + decodeFragment(frag)));
            } catch (err) { /* ignore */ }
          }
          if (!target) target = toAbsolute(rawUrl);
        } else {
          var cur = currentRealUrl();
          target = cur ? cur.href : documentBaseAbsolute();
        }
        /* A refresh meta left in the document keeps its native
         * timer even with its content emptied or the element
         * later removed, which is why it came off above. The
         * isConnected check at the top is what makes a meta
         * withdrawn before the observer ran schedule nothing. */
        if (!target) return true;
        callFn(nativeSetTimeout, o, function () {
          if (isTabTop()) {
            if (shell) {
              try { callShell('replaceNext', [o]); } catch (err) { /* ignore */ }
            }
            navigateWindow(o, target);
          } else {
            navigateWindowReplace(o, target);
          }
        }, delay * 1000);
        return true;
      }

      /* One meta's failure does not skip the metas after it in
       * the same scan: the first failure is rethrown once the
       * scan stands processed, as the record batch below does. */
      function takeEach(metas) {
        var failure = null;
        for (var i = 0; i < metas.length && !done; i++) {
          try { take(metas[i]); }
          catch (err) { if (!failure) failure = err; }
        }
        if (failure) throw failure;
      }

      function scanNode(node) {
        if (done || !node || nodeTypeOf(node) !== 1) return;
        if (localNameOf(node) === 'meta') {
          take(node);
          return;
        }
        if (!firstElementChildOf(node)) return;
        takeEach(elementsByTag(node, 'meta'));
      }

      function scanDocument() {
        var metas;
        try { metas = queryAll(patchDocument, 'meta'); }
        catch (err) { return; }
        takeEach(metas);
      }

      function onRecords(records) {
        /* One record's failure does not skip the rest of the
         * batch: a refresh meta standing after it is still
         * taken over. The first failure is rethrown once the
         * batch stands processed, so it is reported as it
         * was. */
        var failure = null;
        for (var i = 0; i < records.length && !done; i++) {
          var record = records[i];
          try {
            if (record.type === 'attributes') {
              scanNode(record.target);
            } else {
              for (var j = 0; j < record.addedNodes.length && !done; j++) {
                scanNode(record.addedNodes[j]);
              }
            }
          } catch (err) {
            if (!failure) failure = err;
          }
        }
        if (failure) throw failure;
      }

      try {
        observer = new NativeMutationObserver(onRecords);
        /* The document itself, not its document element: the
         * element standing at install time is not guaranteed to be
         * the one the finished document keeps, and an observer on a
         * replaced element sees nothing ever again, while the
         * document node covers whichever element stands under it. */
        observer.observe(patchDocument, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ATTRS
        });
      } catch (err) { /* ignore */ }
      /* The observer stands before the first scan: a failure in
       * that scan is counted by install and must not leave the
       * document with no watcher for a refresh meta arriving
       * after it. */
      try {
        scanDocument();
      } finally {
        if (!done && documentReadyState() === 'loading') {
          callFn(nativeAddEventListener, patchDocument, 'DOMContentLoaded', function () {
            if (!done) scanDocument();
          });
        }
      }
    });

    /* ---- powerful-feature permission requests --------------------------- */
    /*
     * Every request below asks the shell through the bridge: the
     * shell owns the prompt, the joining of identical requests and
     * any stored always-allow decision, and this patch caches no
     * prompt answer outside the session classes below, so revoking
     * a stored grant takes effect on the next call. Two classes of
     * request are allowed for the document
     * session instead, as confirmPermission spells out: a low-risk
     * request that reads no data and whose native API shows no
     * browser prompt of its own (screen wake lock, persistent
     * storage itself, encrypted media without a required persistent
     * identifier, speaker selection through the browser's picker)
     * is allowed without a prompt, and a request whose answer
     * cannot change inside one document (the device list, MIDI
     * without sysex, gamepads) is asked once and the allowance held
     * for the document. The native API is called only after the
     * request is allowed; the browser's own prompt for the proxy
     * origin may still follow. A denial is shaped as the API's own
     * denial (NotAllowedError, a geolocation error with code 1, a
     * 'denied' permission state, a device picker's NotFoundError, ...).
     * With no shell, or in an opaque-origin document, every request is
     * denied here and the native API is never called. A request from a
     * srcdoc, about:blank or blob: child document is likewise always
     * denied: the bridge derives the requesting site origin from the
     * document's proxied location, and such a document has none, so no
     * site can be named in a prompt for it.
     *
     * Arguments are snapshotted before the shell is asked and the
     * snapshot is what the native API receives, in the form the
     * native WebIDL conversion would read: dictionary objects are
     * plain-copied whatever their prototype (a class instance is a
     * dictionary to the native call, so it is one here too), arrays
     * are deep-copied with each getter evaluated once, buffers are
     * copied, string and enum positions are replaced by the one
     * String() conversion of their value, sequence positions by an
     * array of converted strings, and only host objects whose
     * identity the native call needs (an AbortSignal, a Blob, a
     * credential instance, a callback, ...) pass by reference.
     * Mutating the original arguments, or a getter or toString
     * answering differently on a later read, therefore cannot widen
     * the request beyond what was confirmed; after an allow the
     * request is also re-derived from the snapshot and its features
     * and detail must match the confirmed ones exactly.
     *
     * Some requests carry a detail object beside the feature list
     * (MIDI sysex, XR session features, the origin a storage-access
     * request names, ...), so the shell can show and store the
     * decision at that granularity. The feature list alone decides
     * what is asked when no detail is understood.
     *
     * A permission element (camera, microphone, geolocation,
     * usermedia) is not a request route here at all: it never
     * stands in a proxied document (PERMISSION_ELEMENTS
     * above), so the browser's grant for the proxy origin
     * cannot be taken through one around this prompt. A site
     * offering the element falls back to the API route below.
     *
     * Not prompted on: pointer lock, picture-in-picture, print and
     * the file pickers (the contact picker stands removed with
     * its types, as a browser without it answers). Their browser
     * UI is the confirmation and they need the page's transient
     * activation,
     * which an asynchronous shell prompt would spend. Share is the
     * same: the browser's share sheet is the confirmation, so the
     * wrapper below only fixes the shared URL to the real site's
     * and lets the native call run inside the activation. A
     * clipboard write and entering fullscreen likewise run
     * natively and are reported to the shell, which names the real
     * site for the user. permissions.query reflects the shell's
     * stored decision (below) and asks for nothing itself. Battery
     * readings are refused outright below: the tab frame's allow
     * delegation and the Permissions-Policy header both deny the
     * battery feature, but a browser that does not gate
     * navigator.getBattery on that policy would still hand the
     * charge state to every site, so the patch answers with the
     * policy-denied form itself. Sensor readings and the other
     * features with no request API here (accelerometer, gyroscope,
     * magnetometer, ...) are left to that delegation, which
     * denies them; the motion and orientation events, whose
     * features have no Permissions-Policy name for the delegation
     * to deny, are held back below until the document's own
     * request for that feature is allowed. A request from a frame
     * whose embedding delegation denies the feature (an iframe
     * allow list naming
     * it 'none', or a Permissions-Policy that does not allow it
     * here) is refused at once, without a shell prompt the native
     * call could only refuse after an Allow.
     *
     * Worker scopes cannot ask the shell: a dedicated or shared
     * worker has no bridge to it. The worker prelude the vendored
     * controller injects ahead of a worker's own script (see
     * vendor/scramjet/UPSTREAM.md) therefore holds the same line
     * without a prompt: permissions.query answers 'prompt' for a
     * gated feature (never a grant another site earned), the
     * usb / hid / serial / bluetooth device lists are empty,
     * Notification is refused as a denied request is,
     * getBattery, where a browser exposes it in a worker at all,
     * is refused as it is here (where it does not, it stays
     * absent), navigator.serviceWorker is the facade below, so
     * a worker cannot list or unregister the shell's own
     * worker where a browser exposes the container there,
     * setAppBadge / clearAppBadge resolve without badging the
     * shell, and navigator.managed and FileSystemObserver
     * stand absent, as they do in the page below. A service
     * worker's
     * showNotification runs in the service worker's own scope,
     * which neither patch reaches. Push subscription, and
     * ServiceWorkerRegistration.showNotification and
     * getNotifications from the page, are gated below; a
     * notification a service worker shows on its own, for example
     * from a push event, is governed by the browser permission for
     * the proxy origin, which names no site. Worker construction
     * itself is left unchanged, since rewriting the worker script
     * URL to inject a prelude would change the worker's base URL
     * and break relative importScripts; the prelude rides the
     * inject scripts the controller already prepends.
     */

    /* Host objects whose identity a native call needs: an options
     * member naming one of these (a signal, a credential to store, a
     * promise of payment details, a stream in notification data, ...)
     * must reach the native call as itself, so the snapshot passes it
     * by reference. A promise-like or iterable that is not such a
     * host object is plain-copied like everything else: a dictionary
     * carrying a then or a Symbol.iterator member would otherwise
     * pass by reference with live getters, and the price is that a
     * non-native thenable in a promise position, or a generator in
     * a sequence position, reaches the native call as the plain
     * copy and is refused there. Everything else that is not an
     * array, a buffer, a Date, a RegExp, a Map or a Set is
     * plain-copied below, whatever its prototype: the native
     * dictionary conversion reads members off a class instance
     * exactly as off a plain object, and a copy
     * is the only form whose members cannot answer differently when
     * the native call reads them. A dictionary position whose
     * members decide the request is plain-copied even when the value
     * is one of these (plainDictionary below), so subclassing or
     * re-prototyping a host class cannot put a live getter where the
     * request is derived from. */
    var HOST_TYPES = [
      'AbortSignal', 'Blob', 'Promise', 'Credential',
      'PasswordCredential', 'FederatedCredential', 'PublicKeyCredential',
      'OTPCredential', 'DigitalCredential', 'MediaStream',
      'MediaStreamTrack', 'Node', 'MessagePort', 'ImageBitmap',
      'OffscreenCanvas', 'VideoFrame', 'AudioData', 'CryptoKey',
      'ReadableStream', 'WritableStream', 'TransformStream',
      'FileSystemHandle', 'CaptureController', 'URL', 'Error',
      'Event', 'Window', 'Location'
    ];
    /* Captured as the patch installs, before page scripts run: a
     * constructor the page later replaces (or gives a
     * Symbol.hasInstance that answers true for everything) must not
     * decide what passes by reference. The native hasInstance is
     * called directly, so a Symbol.hasInstance the page defines on
     * a host constructor is never consulted, and where the
     * interface carries an attribute whose getter brand-checks its
     * receiver, that getter is called too: a plain object wearing
     * the interface's prototype (Object.setPrototypeOf) passes the
     * prototype-chain test alone and would otherwise pass by
     * reference with its live getters, as a dictionary that
     * answers one way for the request derivation and another for
     * the native call. A promise has no such attribute; its brand
     * check is then, which attaches a no-op reaction to a real
     * promise the snapshot passes on. Error and
     * CaptureController carry no brand-checking attribute this
     * patch can call without a side effect, so the prototype
     * chain alone judges them. */
    var HOST_BRAND = {
      AbortSignal: 'aborted', Blob: 'size', Credential: 'id',
      PasswordCredential: 'password',
      FederatedCredential: 'provider',
      PublicKeyCredential: 'rawId', OTPCredential: 'code',
      DigitalCredential: 'protocol', MediaStream: 'id',
      MediaStreamTrack: 'id', Node: 'nodeType',
      MessagePort: 'onmessage', ImageBitmap: 'width',
      OffscreenCanvas: 'width', VideoFrame: 'codedWidth',
      AudioData: 'numberOfFrames', CryptoKey: 'type',
      ReadableStream: 'locked', WritableStream: 'locked',
      TransformStream: 'readable', FileSystemHandle: 'kind',
      URL: 'href', Event: 'type', Window: 'self', Location: 'href'
    };
    var HOST_CTORS = listFilter(listMap(HOST_TYPES, function (name) {
      var ctor = o[name];
      if (typeof ctor !== 'function') return null;
      var brand = null;
      var prop = HOST_BRAND[name];
      if (prop && ctor.prototype) {
        var desc = objectGetOwnPropertyDescriptor(ctor.prototype, prop);
        if (desc && typeof desc.get === 'function') brand = desc.get;
      }
      return { ctor: ctor, brand: brand, promise: name === 'Promise' };
    }), function (entry) { return !!entry; });
    /* Facades this patch hands the page wearing a host
     * interface's prototype (the credential facade below) carry
     * no internal slots, so the brand check refuses them; the
     * snapshot plain-copies one and puts its prototype back on
     * the copy, so a later wrapper still recognises the
     * interface while the fields it reads are the snapshot's,
     * not live getters the page defined on the facade. */
    var hostFacades = new NativeWeakSet();
    function isHostObject(value) {
      for (var i = 0; i < HOST_CTORS.length; i++) {
        var entry = HOST_CTORS[i];
        try {
          if (!isInstanceOf(value, entry.ctor)) continue;
          if (entry.promise) {
            callFn(nativePromiseThen, value,
              function () {}, function () {});
          } else if (entry.brand) {
            callFn(entry.brand, value);
          }
          return true;
        } catch (err) { /* not this host type, or a revoked proxy */ }
      }
      return false;
    }

    /* Deep snapshot of an argument list, as described above. Throws a
     * TypeError for a structure too deep or too large to snapshot,
     * which the wrappers shape as the API's own rejection.
     * `forcePlain` plain-copies this one value even when it is a host
     * object; nested values keep the usual rule. */
    function snapshotValue(value, memo, depth, budget, forcePlain,
        skipKeys) {
      if (value === null || typeof value !== 'object') return value;
      if (stateHas(memo, value)) return stateGet(memo, value);
      if (depth > 64 || --budget.count < 0) {
        throw new NativeTypeError('The argument is too large to confirm.');
      }
      var copy;
      if (isInstanceOf(value, NativeArrayBuffer)) {
        copy = sliceOf(value, 0);
        stateSet(memo, value, copy);
        return copy;
      }
      if (arrayBufferIsView(value)) {
        if (isInstanceOf(value, NativeDataView)) {
          copy = new NativeDataView(sliceOf(value.buffer, value.byteOffset, value.byteOffset + value.byteLength));
        } else {
          copy = sliceOf(value);
        }
        stateSet(memo, value, copy);
        return copy;
      }
      if (isInstanceOf(value, NativeDate)) {
        copy = new NativeDate(value.getTime());
        stateSet(memo, value, copy);
        return copy;
      }
      if (isInstanceOf(value, NativeRegExp)) {
        copy = new NativeRegExp(value.source, value.flags);
        stateSet(memo, value, copy);
        return copy;
      }
      if (isInstanceOf(value, NativeMap)) {
        copy = new NativeMap();
        stateSet(memo, value, copy);
        listForEach(value, function (v, k) {
          stateSet(copy, snapshotValue(k, memo, depth + 1, budget),
            snapshotValue(v, memo, depth + 1, budget));
        });
        return copy;
      }
      if (isInstanceOf(value, NativeSet)) {
        copy = new NativeSet();
        stateSet(memo, value, copy);
        listForEach(value, function (v) {
          stateAdd(copy, snapshotValue(v, memo, depth + 1, budget));
        });
        return copy;
      }
      var facadeProto = !forcePlain && stateHas(hostFacades, value)
        ? objectGetPrototypeOf(value) : null;
      if (!facadeProto && !forcePlain && !arrayIsArray(value) &&
          isHostObject(value)) {
        return value;
      }
      copy = arrayIsArray(value) ? [] : {};
      if (facadeProto) objectSetPrototypeOf(copy, facadeProto);
      stateSet(memo, value, copy);
      if (arrayIsArray(value)) copy.length = value.length;
      /* Own keys plus inherited enumerable keys: a dictionary member
       * may live on the prototype, and reading it here evaluates its
       * getter exactly once. */
      var keys = objectKeys(value);
      for (var inherited in value) {
        if (indexOfOf(keys, inherited) === -1) pushItem(keys, inherited);
      }
      if (typeof objectGetOwnPropertySymbols === 'function') {
        listForEach(objectGetOwnPropertySymbols(value), function (sym) {
          var desc = objectGetOwnPropertyDescriptor(value, sym);
          if (desc && desc.enumerable) pushItem(keys, sym);
        });
      }
      listForEach(keys, function (key) {
        if (arrayIsArray(value) && key === 'length') return;
        if (skipKeys && indexOfOf(skipKeys, key) !== -1) return;
        objectDefineProperty(copy, key, {
          value: snapshotValue(value[key], memo, depth + 1, budget),
          writable: true, enumerable: true, configurable: true
        });
      });
      return copy;
    }
    function snapshotArgs(args) {
      var memo = new NativeWeakMap();
      var budget = { count: 50000 };
      return listMap(args, function (arg) {
        return snapshotValue(arg, memo, 0, budget);
      });
    }
    function snapshotArg(arg) {
      return snapshotArgs([arg])[0];
    }

    /*
     * A dictionary argument whose members decide the request, in the
     * plain form the native conversion reads: plain-copied even when
     * the value is a host object or an iterable, with each named
     * member read into the copy whether or not it is enumerable (a
     * class getter is not, and the native conversion reads it all
     * the same). The copy is what the request is derived from and
     * what the native call receives, so no member can answer one way
     * for the derivation and another for the native call. A member
     * whose read throws is absent from the copy, for both.
     */
    function plainDictionary(value, members) {
      if (!value || typeof value !== 'object') return value;
      /* The named members are left out of the snapshot's own
       * walk and read once, here: read in both places, a
       * member getter ran twice for one conversion. Their
       * reads therefore stand after the other keys', the
       * price of reading each exactly once while still
       * taking a non-enumerable member the walk cannot see. */
      var copy = snapshotValue(value, new NativeWeakMap(), 0,
        { count: 50000 }, true, members || []);
      listForEach((members || []), function (member) {
        try {
          if (member in value) {
            var memberValue = value[member];
            copy[member] = snapshotArg(memberValue);
          } else delete copy[member];
        } catch (err) {
          try { delete copy[member]; } catch (ignore) { /* keep the copy */ }
        }
      });
      return copy;
    }

    /* A string or enum position, fixed as the one String() conversion
     * the native conversion would perform: an object whose toString
     * answers differently on a later call is converted here, once,
     * and the converted value is both derived from and passed on.
     * undefined stays undefined, so an omitted argument keeps the
     * native default (or the native missing-argument error). */
    function stringPosition(value) {
      return value === undefined ? undefined : NativeString(value);
    }

    /* A DOMString position the patch judges before the native
     * call: converted once here, and the converted string is
     * both judged and handed on, so a value answering
     * differently on a second conversion cannot pass the
     * judging as one string and stand in the document as
     * another. A symbol stands as itself, for the native
     * conversion to refuse in its own words, and undefined
     * stands as stringPosition leaves it. */
    function judgedString(value) {
      return typeof value === 'symbol' ? value
        : stringPosition(value);
    }

    /* The same, for a position whose native conversion is not
     * a plain DOMString one - a Typed OM value, a keyframe
     * value, a declaration value: only an object or function,
     * the values whose conversion page code can answer
     * differently a second time, is converted here. A
     * primitive stands as written for the native conversion,
     * whose answer for it is fixed and, for null and
     * undefined in these positions, not the string form. */
    function judgedObjectString(value) {
      return value && (typeof value === 'object' ||
          typeof value === 'function')
        ? NativeString(value) : value;
    }

    /* A sequence-of-strings position, fixed as an array of converted
     * strings: a Set, a generator or any other iterable is consumed
     * here, once, and each element is converted once, so the list
     * the request names is the list the native call receives. A
     * value that is no sequence at all (null, a number) is left for
     * the native conversion to refuse. */
    function sequencePosition(value) {
      if (value === undefined || value === null ||
          (typeof value !== 'object' && typeof value !== 'function' &&
           typeof value !== 'string')) {
        return value;
      }
      var size = typeof value.length === 'number' ? value.length
        : (typeof value.size === 'number' ? value.size : null);
      if (size !== null && size > 10000) {
        throw new NativeTypeError('The argument is too large to confirm.');
      }
      return arrayFrom(value, function (item) { return NativeString(item); });
    }

    /* The detail object sent with a request: only strings, booleans
     * and short string lists, so the bridge can validate and display
     * it without trusting the page. The keys, their exact shapes and
     * their caps are the shell's one definition (common/config.js
     * Y.permissionDetail and its MAX_PERMISSION_DETAIL_LIST /
     * MAX_PERMISSION_DETAIL_ITEM / MAX_PERMISSION_ORIGIN caps,
     * validated in container/bridge-proxy.js); this function runs in
     * the page realm and cannot read it, so the caps are restated
     * here at the same values. A detail past a cap, or of a shape
     * the definition does not allow, is invalid (undefined), never
     * truncated into a narrower request than the one being made:
     * the caller denies it instead of asking about part of it. */
    var DETAIL_MAX_STRING = 512; // config MAX_PERMISSION_ORIGIN
    var DETAIL_MAX_LIST = 32; // config MAX_PERMISSION_DETAIL_LIST
    var DETAIL_MAX_ITEM = 100; // config MAX_PERMISSION_DETAIL_ITEM
    /* The refused set is common/text.js stripControlBidi's,
     * restated here as the caps are: the zero-width joiner
     * and non-joiner stand, as they stand there, and every
     * invisible or reordering character beside them is
     * refused, tag characters included. */
    function detailItemOk(text) {
      if (!text || text.length > DETAIL_MAX_ITEM) return false;
      for (var i = 0; i < text.length; i++) {
        var code = stringCharCodeAt(text, i);
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
            code === 0x00ad || code === 0x061c || code === 0x180e ||
            code === 0x200b || code === 0x200e || code === 0x200f ||
            (code >= 0x2028 && code <= 0x202e) ||
            (code >= 0x2060 && code <= 0x2064) ||
            (code >= 0x2066 && code <= 0x206f) ||
            (code >= 0xfff9 && code <= 0xfffb) || code === 0xfeff) {
          return false;
        }
        if (code >= 0xd800 && code <= 0xdbff) {
          var next = i + 1 < text.length ? stringCharCodeAt(text, i + 1) : 0;
          if (next < 0xdc00 || next > 0xdfff) return false;
          if (code === 0xdb40 &&
              (next === 0xdc01 ||
               (next >= 0xdc20 && next <= 0xdc7f))) return false;
          i++;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          return false;
        }
      }
      return true;
    }
    function cleanDetail(detail) {
      if (detail === null || detail === undefined) return null;
      if (typeof detail !== 'object' || arrayIsArray(detail)) return undefined;
      var keys = objectKeys(detail);
      if (!keys.length) return null;
      if (keys.length > 9) return undefined;
      var out = {};
      for (var i = 0; i < keys.length; i++) {
        var value = detail[keys[i]];
        if (typeof value === 'boolean') {
          out[keys[i]] = value;
        } else if (typeof value === 'string') {
          if (value.length > DETAIL_MAX_STRING) return undefined;
          out[keys[i]] = value;
        } else if (arrayIsArray(value)) {
          if (value.length > DETAIL_MAX_LIST) return undefined;
          for (var j = 0; j < value.length; j++) {
            if (typeof value[j] !== 'string' || !detailItemOk(value[j])) {
              return undefined;
            }
          }
          out[keys[i]] = sliceOf(value);
        } else {
          return undefined;
        }
      }
      return out;
    }

    /* Two requests name the same thing: the same feature set and a
     * detail that cleans to the same object. */
    function sameRequest(a, b) {
      if (!a || !b) return false;
      if ((a.policy || null) !== (b.policy || null)) return false;
      var features = function (list) { return listJoin(listSort(sliceOf(list)), ','); };
      if (features(a.features) !== features(b.features)) return false;
      var detailA = cleanDetail(a.detail);
      var detailB = cleanDetail(b.detail);
      if (detailA === undefined || detailB === undefined) return false;
      var canonical = function (detail) {
        if (!detail) return '';
        return listJoin(listMap(listSort(objectKeys(detail)), function (key) {
          return key + '=' + jsonStringify(detail[key]);
        }), '\n');
      };
      return canonical(detailA) === canonical(detailB);
    }

    /*
     * How a request is confirmed, by feature and detail:
     *
     *   'auto'    allowed for the document session without a prompt.
     *             The request reads no data off the device and its
     *             native API shows no browser prompt, so a shell
     *             prompt would be the only confirmation and would
     *             guard nothing the user can lose: a screen wake
     *             lock (battery, released with the document),
     *             persistent storage itself (an eviction exemption,
     *             no data read; a file system handle's access
     *             carries a detail and is not this), encrypted
     *             media (a key system, unless a configuration
     *             requires a persistent identifier, which the
     *             request derivation marks 'prompt'), and speaker
     *             selection (the browser's picker, or routing to an
     *             output the page already enumerated).
     *   'session' asked once; an allowance is held for the document.
     *             The answer exposes the same facts on every call
     *             inside one document, so asking again guards
     *             nothing: the media device list (kinds and, once a
     *             media grant exists for the proxy origin, labels),
     *             MIDI without sysex (device input), and gamepads
     *             (input state and identity).
     *   'prompt'  asked on every call. Everything that reads a
     *             sensor, a location, the clipboard, a credential
     *             or a device, spends money, identifies the user to
     *             another party, or persists beyond the document.
     *
     * A caller that derives more than the feature and detail name
     * (encrypted media above) passes its policy explicitly; it can
     * only narrow an 'auto' to a prompt, never widen a prompt.
     */
    function permissionPolicy(features, detail, policy) {
      if (features.length !== 1) return 'prompt';
      var feature = features[0];
      var derived = 'prompt';
      if (feature === 'screen-wake-lock' ||
          feature === 'speaker-selection' ||
          feature === 'encrypted-media' ||
          (feature === 'persistent-storage' && !detail)) {
        derived = 'auto';
      } else if (feature === 'device-enumeration' ||
          feature === 'gamepad' ||
          (feature === 'midi' && detail && detail.sysex === false)) {
        derived = 'session';
      }
      if (policy === 'prompt') return 'prompt';
      return derived;
    }
    /* Allowances held for this document, by feature set and detail.
     * A denial is never held: the shell's block cooldown, not this
     * patch, decides how soon a refused request may ask again. */
    var sessionGrants = objectCreate(null);
    function sessionGrantKey(features, cleaned) {
      /* Canonical: the same detail built in a different key
       * order is the same grant, as sameRequest already judges
       * it. List order stands - it is part of the detail as
       * named, and widening past it is not this key's to do. */
      var detail = cleaned ? listJoin(listMap(listSort(objectKeys(cleaned)), function (key) {
        return key + '=' + jsonStringify(cleaned[key]);
      }), '\n') : '';
      return listJoin(listSort(sliceOf(features)), ',') + '\n' + detail;
    }

    /*
     * Whether this document's own delegation already denies a
     * feature, so asking the shell could only end in a native
     * refusal after an Allow: an embedding frame's allow list
     * naming the feature 'none' (collected by the plugin into
     * boot.delegationDeniedFeatures, since a browser without a
     * permissions-policy object still honours that list), or the
     * document's permissions policy not allowing the feature
     * here. Seven gated features have no Permissions-Policy name
     * and cannot be denied this way; they are never in either
     * list. A policy object that does not know the feature name
     * at all is not read as a denial: the name is only judged
     * where the browser lists it among its policy features.
     * A policy read that throws denies: the delegation cannot
     * be shown to allow the feature, and asking the shell
     * could only end in a native refusal after an Allow. The
     * price is a feature the policy object throws on for a
     * reason other than denying it - an unrecognised name
     * where no feature list stands to filter it first -
     * standing denied without a prompt.
     */
    var NO_POLICY_NAME = {
      'notifications': true, 'credential-management': true,
      'device-motion': true, 'device-orientation': true,
      'persistent-storage': true, 'device-enumeration': true,
      'file-system-access': true
    };
    var delegationDenied = objectCreate(null);
    listForEach((boot.delegationDeniedFeatures || []), function (feature) {
      delegationDenied[feature] = true;
    });
    var policyFeatures = null; // null: not read yet; false: no list
    function delegationDenies(feature) {
      if (NO_POLICY_NAME[feature]) return false;
      if (delegationDenied[feature]) return true;
      try {
        if (!nativePermissionsPolicy ||
            typeof policyAllowsFeature !== 'function') {
          return false;
        }
        if (policyFeatures === null) {
          policyFeatures = typeof policyFeaturesFn === 'function'
            ? callFn(policyFeaturesFn, nativePermissionsPolicy)
            : false;
        }
        if (arrayIsArray(policyFeatures) &&
            indexOfOf(policyFeatures, feature) === -1) {
          return false;
        }
        return !callFn(policyAllowsFeature,
          nativePermissionsPolicy, feature);
      } catch (err) {
        return true;
      }
    }

    /*
     * Asks the shell about a feature request and delivers, by
     * callback and always asynchronously, the per-feature
     * result { allowed: [...], denied: [...] } naming
     * every feature asked for: a request for several features can
     * be partly allowed, and a caller that can proceed with part
     * of it (getUserMedia with one of camera / microphone) does.
     * The bridge answers in the same shape; a plain boolean from
     * it is read as all or nothing. A feature this document's
     * delegation already denies (delegationDenies) is refused
     * here and never reaches the shell's prompt; the rest of a
     * multi-feature request is asked about as usual.
     *
     * A decision the shell answers here is also a change of the
     * standing a permissions.query facade for that feature
     * reports (an always-allow stored, a block cooldown started,
     * a session allowance taken): the browser's own status for
     * the proxy origin does not move for it, so no native change
     * event stands to refresh the facade, and the refreshers the
     * query section registers below are run for the features
     * decided. A change made elsewhere - a stored grant revoked
     * in the shell's settings, a block cooldown expiring, a
     * decision in another document - reaches a standing facade
     * only on its next query or native change; no poll stands
     * for it.
     */
    var permissionStatusRefreshers = [];
    function refreshPermissionStatuses(features) {
      listForEach(permissionStatusRefreshers, function (entry) {
        if (indexOfOf(features, entry.feature) === -1) return;
        try { entry.refresh(); } catch (err) { /* the facade stands */ }
      });
    }
    function confirmPermission(features, detail, policy, callback) {
      if (typeof policy === 'function') {
        callback = policy;
        policy = null;
      }
      if (typeof detail === 'function') {
        callback = detail;
        detail = null;
        policy = null;
      }
      var delivered = false;
      var deliver = function (outcome) {
        if (delivered) return;
        delivered = true;
        callFn(nativeQueueMicrotask, o, function () {
          callback(outcome);
        });
      };
      var result = function (allowed) {
        var granted = listFilter(features, function (feature) {
          return indexOfOf(allowed, feature) !== -1;
        });
        return {
          allowed: granted,
          denied: listFilter(features, function (feature) {
            return indexOfOf(granted, feature) === -1;
          })
        };
      };
      if (!shell || isOpaque()) {
        deliver(result([]));
        return;
      }
      try {
        var cleaned = cleanDetail(detail);
        /* An invalid detail is denied here, not asked about in a
         * truncated form (see cleanDetail). */
        if (cleaned === undefined) {
          deliver(result([]));
          return;
        }
        var askable = listFilter(features, function (feature) {
          return !delegationDenies(feature);
        });
        if (!askable.length) {
          deliver(result([]));
          return;
        }
        var how = permissionPolicy(askable, cleaned, policy);
        if (how === 'auto') {
          deliver(result(askable));
          return;
        }
        var key = sessionGrantKey(askable, cleaned);
        if (how === 'session' && sessionGrants[key]) {
          deliver(result(askable));
          return;
        }
        var req = { opener: o, features: sliceOf(askable) };
        if (cleaned) req.detail = cleaned;
        callShell('requestPermission', [
          req,
          function (answer) {
            var allowed = answer === true ? askable
              : (answer && arrayIsArray(answer.allowed)
                ? answer.allowed : []);
            var outcome = result(allowed);
            if (!outcome.denied.length && how === 'session') {
              sessionGrants[key] = true;
            }
            refreshPermissionStatuses(askable);
            deliver(outcome);
          }
        ]);
      } catch (err) {
        deliver(result([]));
      }
    }

    /* confirmPermission for a caller that needs every feature:
     * true only when none was denied. */
    function confirmAll(features, detail, policy, callback) {
      if (typeof policy === 'function') {
        callback = policy;
        policy = null;
      }
      if (typeof detail === 'function') {
        callback = detail;
        detail = null;
        policy = null;
      }
      confirmPermission(features, detail, policy, function (outcome) {
        callback(!outcome.denied.length);
      });
    }

    function deniedError(name, message) {
      try {
        return new NativeDOMException(message, name);
      } catch (err) {
        var e = new NativeError(message);
        e.name = name;
        return e;
      }
    }
    function notAllowed(feature) {
      return deniedError('NotAllowedError',
        'The request to use ' + feature + ' was denied.');
    }

    /* A feature request as featuresFor returns it: a feature list, an
     * object { features, detail, policy, partial }, or null for no
     * confirmation. policy, when present, is confirmPermission's.
     * partial(args, allowedFeatures), when present, narrows the
     * snapshotted arguments to the allowed part of a partly
     * allowed request (or returns null when no part can proceed);
     * without it a partly allowed request is denied whole. */
    function normalizeRequest(result) {
      if (!result) return null;
      if (arrayIsArray(result)) return { features: result, detail: null };
      return result;
    }
    /* Runs the native call only when the shell allows the request.
     * onDeny either throws the API's denial error or returns its
     * denial value ('denied', false, an empty device list, null).
     * verify, when given, re-derives the request from the snapshot
     * after an allow and must still match the confirmed request. */
    function gated(thisArg, nativeFn, args, features, onDeny, detail, verify) {
      var snapshot;
      try {
        snapshot = snapshotArgs(args);
      } catch (err) {
        return promiseReject(err);
      }
      return new NativePromise(function (resolve, reject) {
        confirmAll(features, detail, function (allowed) {
          try {
            if (!allowed || (verify && !verify(snapshot))) {
              resolve(onDeny(snapshot));
              return;
            }
            resolve(applyFn(nativeFn, thisArg, snapshot));
          } catch (err) {
            reject(err);
          }
        });
      });
    }

    /* The native hasInstance, captured above: a Symbol.hasInstance
     * the page defines on an interface must not answer for the
     * brand checks the wrappers below make. */
    function isInstance(value, ctor) {
      return isInstanceOf(value, ctor);
    }

    /*
     * A facade that is itself an EventTarget, wearing the native
     * interface's prototype (PermissionStatus, Notification)
     * through one intermediate prototype of its own: its
     * listeners see the facade as target, currentTarget and this,
     * a page dispatching an event on it by hand reaches its
     * handlers, and addEventListener is the native one, brand
     * check and all - the instance carries EventTarget's own
     * internal slots, only its prototype is swapped. The
     * intermediate carries the facade's on* accessors
     * (defineEventHandler), as the native interface's prototype
     * carries its own, so deleting facade.onchange removes
     * nothing and assigning again runs the setter instead of
     * creating an own data property over a trampoline still
     * holding the old handler. instanceof the interface and
     * EventTarget both hold through the intermediate; the price
     * is that Object.getPrototypeOf(facade) is the intermediate,
     * not the interface's prototype, so an equality check
     * against that prototype fails where a native instance's
     * would pass (and the on* names are inherited, not own keys,
     * as natively). The other price is the reliance itself: an
     * engine whose EventTarget methods refused a swapped
     * prototype would break the facade's events where a hidden
     * delegate target would not, and the native interface's own
     * methods (Notification's close, say) still brand-check
     * against the native interface, so those stay shadowed by
     * the facade's own. If the prototype cannot be swapped the
     * facade is a plain EventTarget: its events still behave,
     * only instanceof the interface is lost.
     */
    var facadeProtos = new NativeWeakMap();
    function eventFacade(proto) {
      var facade = new NativeEventTarget();
      var intermediate = objectCreate(proto || NativeEventTarget.prototype);
      try {
        objectSetPrototypeOf(facade, intermediate);
        stateSet(facadeProtos, facade, intermediate);
      } catch (err) { /* a plain EventTarget still carries the events */ }
      return facade;
    }

    /* An on* handler property on such a facade, with the native
     * registration semantics: the handler takes its place in the
     * listener order when first set, keeps that place when
     * replaced, and leaves the order when set to a non-function.
     * The accessor stands on the facade's intermediate prototype
     * (eventFacade), never as an own property a page could delete
     * and then shadow with a plain assignment. Registration goes
     * through EventTarget.prototype directly, so a page shadowing
     * the facade's own addEventListener cannot move or lose the
     * handler. */
    function defineEventHandler(facade, key, type) {
      var handler = null;
      var registered = false;
      function trampoline(ev) {
        if (handler) callFn(handler, facade, ev);
      }
      objectDefineProperty(stateGet(facadeProtos, facade) || facade, key, {
        get: function () { return handler; },
        set: function (value) {
          handler = typeof value === 'function' ? value : null;
          if (handler && !registered) {
            callFn(nativeAddEventListener, facade, type, trampoline);
            registered = true;
          } else if (!handler && registered) {
            callFn(nativeRemoveEventListener, facade, type, trampoline);
            registered = false;
          }
        },
        enumerable: true,
        configurable: true
      });
    }

    /* Fires an event on a facade from inside, through the native
     * dispatch whatever the page shadowed on the facade itself. */
    function fireOnFacade(facade, type) {
      try {
        callFn(nativeDispatchEvent, facade, new NativeEvent(type));
      } catch (err) { /* ignore */ }
    }

    /* A gated API that could not be installed stays ungated;
     * that is counted and told to the shell side, which names
     * it in its own console, instead of standing silent. The
     * count is this document's running total; no page data
     * crosses with it. */
    function reportPatchInstallFailure() {
      installFailures++;
      if (boot.reportInstallFailure) {
        try {
          callHost(boot.reportInstallFailure, null,
            [installFailures]);
        } catch (err) { /* the count stands in this realm */ }
      }
    }

    /* Installs one section of the patch; a failure installing it
     * (a throwing getter on the prototype chain, a missing
     * interface, a property a realm stands non-writable) must not
     * take the sections after it - the link and form listeners
     * at the end included - down with it. The failure is counted
     * and told to the shell (above), not silent. */
    function install(fn) {
      try { fn(); } catch (err) { reportPatchInstallFailure(); }
    }

    /* A wrapped constructor's prototype answers the wrapped
     * constructor, not the native one, as instance.constructor
     * and a subclass's prototype chain read it: left native,
     * that identity constructs straight past the wrap (a
     * Worker realm no patch stands in, an AudioContext running
     * before interaction, a PaymentRequest whose URL-form
     * method manifest the browser fetches unnamed, a
     * MediaMetadata artwork address loaded as written, a
     * KeyframeEffect background image the same). The vendor
     * stamps its own wrapped globals the same way (RawProxy in
     * scramjet.js); a wrap stacked on an earlier wrap stamps
     * over it, so the identity a page reads is the constructor
     * standing on the global. Only a prototype whose
     * constructor names the wrapped function itself is
     * stamped. The prototype object itself is kept, so
     * instanceof, subclassing and the native brand checks
     * stand as they did. */
    function stampConstructor(native, wrapped) {
      try {
        var proto = native && native.prototype;
        if (!proto || (typeof proto !== 'object' &&
            typeof proto !== 'function')) return;
        var desc = objectGetOwnPropertyDescriptor(proto, 'constructor');
        if (!desc || desc.value !== native) return;
        objectDefineProperty(proto, 'constructor', {
          value: wrapped, writable: true, configurable: true
        });
      } catch (err) { /* the native identity stands */ }
    }

    /* Replaces obj[key] with wrapper, keeping the native name and
     * length so page scripts inspecting the method see the usual
     * shape. Assignment is tried first, then defineProperty, for a
     * property that is configurable but not writable. When the
     * wrapper cannot be installed, denyStub is installed the same
     * way, so the native API does not stay reachable ungated through
     * obj[key]; only a property that is neither writable nor
     * configurable defeats both. Returns the native function, or
     * null when there is none or nothing could be installed. */
    function installWrapper(obj, key, wrapper, denyStub) {
      if (!obj) return null;
      var nativeFn;
      try {
        nativeFn = obj[key];
      } catch (err) {
        reportPatchInstallFailure();
        return null;
      }
      if (typeof nativeFn !== 'function') return null;
      listForEach([wrapper, denyStub], function (fn) {
        if (typeof fn !== 'function') return;
        try {
          objectDefineProperty(fn, 'name', { value: nativeFn.name, configurable: true });
          objectDefineProperty(fn, 'length', { value: nativeFn.length, configurable: true });
        } catch (err) { /* the shape is cosmetic */ }
      });
      function attempt(fn) {
        if (typeof fn !== 'function') return false;
        try {
          obj[key] = fn;
          if (obj[key] === fn) return true;
        } catch (err) { /* fall through to defineProperty */ }
        try {
          objectDefineProperty(obj, key, {
            value: fn, writable: true, configurable: true
          });
          return obj[key] === fn;
        } catch (err) {
          return false;
        }
      }
      if (attempt(wrapper)) return nativeFn;
      /* A deny stub that is the native function itself is no
       * stub: installing it succeeds by standing where it
       * already stood, the API ungated, and counted as no
       * failure. It is a failure, and counted as one. */
      if (denyStub !== nativeFn && attempt(denyStub)) return nativeFn;
      reportPatchInstallFailure();
      return null;
    }

    /*
     * Wraps a promise-returning method. featuresFor(args) gives the
     * feature request to ask about, null for a call that needs no
     * confirmation (an inline XR session), or throws the TypeError
     * the native call would reject with. It receives the snapshot,
     * and the snapshot is what the native call receives. onDeny(args)
     * shapes the denial; the default is NotAllowedError.
     * normalizeArgs, when given, fixes the arguments' dictionary,
     * string and sequence positions in the form the native
     * conversion reads (plainDictionary / stringPosition /
     * sequencePosition) before they are snapshotted and the request
     * is derived from the snapshot. prepareArgs, when given, runs
     * after an allow on the confirmed snapshot and may resolve to
     * the arguments the native call receives (showNotification
     * resolving its image addresses through the proxy); it cannot
     * widen the confirmed request, which was derived and re-derived
     * before it runs. transformResult, when given, receives the
     * native result and the confirmed snapshot and returns (or
     * resolves to) what the page is handed: the form in which a
     * result naming the shared proxy origin - another site's
     * notifications, the browser's own device ids - is narrowed to
     * this site's before it crosses.
     */
    function wrapPromiseMethod(obj, key, ctor, featuresFor, onDeny,
      normalizeArgs, prepareArgs, transformResult) {
      install(function () {
        if (!obj || typeof obj[key] !== 'function') return;
        var nativeFn = obj[key];
        function denyFor(request, args) {
          var deny = onDeny || function () {
            throw notAllowed(listJoin(request.features, ' and '));
          };
          return deny(args);
        }
        function run(that, args, stubOnly) {
          if (ctor && !isInstance(that, ctor)) {
            return promiseReject(new NativeTypeError('Illegal invocation'));
          }
          var snapshot;
          var request;
          try {
            if (normalizeArgs) normalizeArgs(args);
            snapshot = snapshotArgs(args);
            request = normalizeRequest(featuresFor(snapshot));
          } catch (err) {
            return promiseReject(err);
          }
          /* The page is handed a native promise (see the
           * captured Promise above); the shell's answer arrives
           * by callback, so no promise the page replaced can
           * carry a forged allow into the native call. */
          var finish = function (result, resolve, reject) {
            if (!transformResult) {
              resolve(result);
              return;
            }
            promiseThen(promiseResolve(result), function (value) {
              try {
                resolve(transformResult(value, snapshot));
              } catch (err) { reject(err); }
            }, reject);
          };
          if (!request) {
            if (stubOnly) {
              return promiseReject(notAllowed('this feature'));
            }
            try {
              var nativeResult = applyFn(nativeFn, that, snapshot);
              if (!transformResult) return nativeResult;
              return promiseThen(promiseResolve(nativeResult),
                function (value) {
                  return transformResult(value, snapshot);
                });
            } catch (err) {
              return promiseReject(err);
            }
          }
          if (stubOnly) {
            return new NativePromise(function (resolve, reject) {
              callFn(nativeQueueMicrotask, o, function () {
                try { resolve(denyFor(request, snapshot)); }
                catch (err) { reject(err); }
              });
            });
          }
          return new NativePromise(function (resolve, reject) {
            confirmPermission(request.features, request.detail,
              request.policy, function (outcome) {
                try {
                  if (!outcome.allowed.length) {
                    resolve(denyFor(request, snapshot));
                    return;
                  }
                  var confirmed = request;
                  if (outcome.denied.length) {
                    /* Partly allowed: only a request that can
                     * narrow its arguments to the allowed part
                     * proceeds, and only with that part. */
                    if (typeof request.partial !== 'function') {
                      resolve(denyFor(request, snapshot));
                      return;
                    }
                    var narrowed =
                      request.partial(snapshot, outcome.allowed);
                    if (!narrowed) {
                      resolve(denyFor(request, snapshot));
                      return;
                    }
                    snapshot = narrowed;
                    confirmed = {
                      features: outcome.allowed,
                      detail: request.detail,
                      policy: request.policy
                    };
                  }
                  /* Re-derive from the snapshot: the request
                   * that reaches the native API must be the
                   * confirmed one, features and detail alike. */
                  var again;
                  try {
                    again = normalizeRequest(featuresFor(snapshot));
                  } catch (err) {
                    resolve(denyFor(request, snapshot));
                    return;
                  }
                  if (!sameRequest(again, confirmed)) {
                    resolve(denyFor(request, snapshot));
                    return;
                  }
                  if (!prepareArgs) {
                    finish(applyFn(nativeFn, that, snapshot),
                      resolve, reject);
                    return;
                  }
                  promiseThen(promiseResolve(prepareArgs(snapshot)),
                    function (prepared) {
                      try {
                        finish(applyFn(nativeFn, that, prepared),
                          resolve, reject);
                      } catch (err) { reject(err); }
                    }, reject);
                } catch (err) {
                  reject(err);
                }
              });
          });
        }
        installWrapper(obj, key,
          function () { return run(this, callFn(arraySlice, arguments), false); },
          function () { return run(this, callFn(arraySlice, arguments), true); });
      });
    }

    function fixedFeatures(features) {
      return function () { return features; };
    }
    /* A normalizeArgs fixing the first argument as a plain
     * dictionary with the named members (see plainDictionary). */
    function dictionaryArg(members) {
      return function (args) {
        args[0] = plainDictionary(args[0], members);
      };
    }
    function devicePickerDenied() {
      throw deniedError('NotFoundError', 'No device was selected.');
    }
    function emptyDeviceList() { return []; }

    /*
     * Media device identity is namespaced by the site's origin.
     * The browser's deviceId and groupId are the same for every
     * site sharing the proxy origin, so a list handed over as
     * written lets two sites correlate the same device (and a
     * label another site's camera or microphone grant exposed
     * names the device to a site that was granted neither). The
     * id a site sees is a stable hash of its origin and the
     * browser's id: the same device reads the same on every
     * visit from this site and unrelated from another. The hash
     * is synchronous because sinkId and a track's settings are
     * read synchronously; two seeded 53-bit hashes stand where
     * one would leave collisions within reach of a device list.
     * An empty id stays empty, as a browser with no grant
     * answers it. The mapping back is held for the document, so
     * an id the page was handed can be named again - in
     * getUserMedia constraints, setSinkId, an AudioContext's
     * sinkId - and reaches the native call as the browser's
     * own; an id this document never handed out stands as
     * written, for the native call to refuse on its own terms
     * - the AudioContext constructor's sinkId apart, whose
     * native call refuses nothing and which the constructor
     * wrap below therefore refuses itself.
     * The price is that an id stored by the site and named in a
     * later document is not in that document's mapping: it
     * reaches the native call as written and is refused there,
     * so a site must enumerate again before it can name a
     * device it stored. A label is handed over only for a kind
     * this site holds the grant for: camera for a video input,
     * microphone for an audio input, microphone or a speaker
     * selection made in this document for an audio output.
     * The grant is the one this document obtained, or a stored
     * always-allow the shell reports for the site; another
     * site's grant, which is what made the browser fill the
     * label in, does not count.
     */
    var rawBySiteDeviceId = objectCreate(null);
    var siteByRawDeviceId = objectCreate(null);
    var mediaGrants = { camera: false, microphone: false, speaker: false };
    function deviceIdHash(text, seed) {
      var h1 = 0xdeadbeef ^ seed;
      var h2 = 0x41c6ce57 ^ seed;
      for (var i = 0; i < text.length; i++) {
        var ch = stringCharCodeAt(text, i);
        h1 = mathImul(h1 ^ ch, 2654435761);
        h2 = mathImul(h2 ^ ch, 1597334677);
      }
      h1 = mathImul(h1 ^ (h1 >>> 16), 2246822507) ^
        mathImul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = mathImul(h2 ^ (h2 >>> 16), 2246822507) ^
        mathImul(h1 ^ (h1 >>> 13), 3266489909);
      var hex = numberToString(h2 >>> 0, 16);
      return sliceOf('00000000', hex.length) + hex;
    }
    function siteDeviceId(raw) {
      if (typeof raw !== 'string' || raw === '') return raw;
      if (siteByRawDeviceId[raw]) return siteByRawDeviceId[raw];
      var here = currentRealUrl();
      var origin = here && here.origin && here.origin !== 'null'
        ? here.origin : '';
      if (!origin && boot.documentBaseUrl) {
        try { origin = new NativeURL(boot.documentBaseUrl).origin; }
        catch (err) { origin = ''; }
      }
      var text = origin + '\n' + raw;
      var id = deviceIdHash(text, 0) + deviceIdHash(text, 1) +
        deviceIdHash(text, 2) + deviceIdHash(text, 3);
      rawBySiteDeviceId[id] = raw;
      siteByRawDeviceId[raw] = id;
      return id;
    }
    function rawDeviceId(siteId) {
      return typeof siteId === 'string' && rawBySiteDeviceId[siteId]
        ? rawBySiteDeviceId[siteId] : siteId;
    }
    /* A constraint value naming devices - a string, a list, or
     * an exact / ideal dictionary of either - with each id put
     * through map. Anything else stands for the native
     * conversion to judge. */
    function mapDeviceIdValue(value, map) {
      if (typeof value === 'string') return map(value);
      if (arrayIsArray(value)) {
        return listMap(value, function (item) {
          return typeof item === 'string' ? map(item) : item;
        });
      }
      if (value && typeof value === 'object') {
        var copy = {};
        listForEach(objectKeys(value), function (key) {
          copy[key] = (key === 'exact' || key === 'ideal')
            ? mapDeviceIdValue(value[key], map) : value[key];
        });
        return copy;
      }
      return value;
    }
    /* The deviceId / groupId members of one track-constraints
     * dictionary, put through map in place. */
    function mapConstraintDeviceIds(constraints, map) {
      if (!constraints || typeof constraints !== 'object') return;
      listForEach(['deviceId', 'groupId'], function (key) {
        if (key in constraints) {
          constraints[key] = mapDeviceIdValue(constraints[key], map);
        }
      });
    }
    /* A settings / capabilities dictionary's ids, in this
     * site's form, in place. */
    function siteSettingsIds(settings) {
      if (settings && typeof settings === 'object') {
        if (typeof settings.deviceId === 'string') {
          settings.deviceId = siteDeviceId(settings.deviceId);
        }
        if (typeof settings.groupId === 'string') {
          settings.groupId = siteDeviceId(settings.groupId);
        }
      }
      return settings;
    }
    /* The camera / microphone grant this site holds: obtained
     * in this document, or a stored always-allow the shell
     * reports. A stored entry answers granted for an https
     * origin alone, as permissions.query answers it. */
    function shellMediaGrant(feature, callback) {
      var delivered = false;
      var deliver = function (granted) {
        if (delivered) return;
        delivered = true;
        callFn(nativeQueueMicrotask, o, function () {
          callback(granted);
        });
      };
      if (mediaGrants[feature]) {
        deliver(true);
        return;
      }
      if (!shell || isOpaque() ||
          typeof shell.permissionState !== 'function') {
        deliver(false);
        return;
      }
      try {
        callShell('permissionState', [
          { opener: o, features: [feature] },
          function (state) {
            var here = null;
            try { here = currentRealUrl(); } catch (err) { /* no site */ }
            deliver(state === 'granted' && !!here &&
              here.protocol === 'https:');
          }
        ]);
      } catch (err) {
        deliver(false);
      }
    }
    function siteMediaGrants(callback) {
      var grants = {};
      var pending = 2;
      var done = function () {
        if (--pending === 0) callback(grants);
      };
      shellMediaGrant('camera', function (granted) {
        grants.camera = granted;
        done();
      });
      shellMediaGrant('microphone', function (granted) {
        grants.microphone = granted;
        done();
      });
    }
    function deviceLabelAllowed(kind, grants) {
      if (kind === 'videoinput') return grants.camera;
      if (kind === 'audioinput') return grants.microphone;
      if (kind === 'audiooutput') {
        return grants.microphone || mediaGrants.speaker;
      }
      return false;
    }
    /* One device as the page may see it: a facade on the
     * device's own prototype (so instanceof holds), carrying
     * the namespaced ids and the label this site may read.
     * toJSON and getCapabilities are the facade's own, as the
     * native ones brand-check against the device the page is
     * not handed. */
    function siteDeviceInfo(device, grants) {
      var fields = {
        deviceId: siteDeviceId(device.deviceId),
        kind: device.kind,
        label: deviceLabelAllowed(device.kind, grants)
          ? device.label : '',
        groupId: siteDeviceId(device.groupId)
      };
      var facade = objectCreate(objectGetPrototypeOf(device));
      var descriptors = {};
      listForEach(objectKeys(fields), function (key) {
        descriptors[key] = {
          value: fields[key], enumerable: true
        };
      });
      descriptors.toJSON = {
        value: function () {
          return {
            deviceId: fields.deviceId, kind: fields.kind,
            label: fields.label, groupId: fields.groupId
          };
        },
        writable: true
      };
      if (typeof device.getCapabilities === 'function') {
        descriptors.getCapabilities = {
          value: function () {
            return siteSettingsIds(device.getCapabilities());
          },
          writable: true
        };
      }
      objectDefineProperties(facade, descriptors);
      return facade;
    }
    /* A stream this document obtained is the grant its tracks
     * name, for the labels above. */
    function noteMediaStream(stream) {
      try {
        listForEach(stream.getTracks(), function (track) {
          if (track.kind === 'video') mediaGrants.camera = true;
          if (track.kind === 'audio') mediaGrants.microphone = true;
        });
      } catch (err) { /* no tracks to read */ }
      return stream;
    }

    /* getUserMedia asks for camera and/or microphone as its
     * constraints name them, in one prompt. */
    function mediaFeatures(args) {
      var constraints = args[0];
      if (!constraints || typeof constraints !== 'object') {
        throw new NativeTypeError('getUserMedia requires a constraints object.');
      }
      var features = [];
      if (constraints.video) pushItem(features, 'camera');
      if (constraints.audio) pushItem(features, 'microphone');
      if (!features.length) {
        throw new NativeTypeError('getUserMedia requires at least one of audio and video.');
      }
      return features;
    }

    /* The constraints narrowed to the allowed part of a partly
     * allowed getUserMedia request: the refused kind is removed,
     * so the native call captures only what was allowed. Null
     * when neither kind was allowed. */
    function partialMediaArgs(args, allowed) {
      var constraints = args[0];
      if (!constraints || typeof constraints !== 'object') return null;
      var narrowed = {};
      if (constraints.video && indexOfOf(allowed, 'camera') !== -1) {
        narrowed.video = constraints.video;
      }
      if (constraints.audio && indexOfOf(allowed, 'microphone') !== -1) {
        narrowed.audio = constraints.audio;
      }
      if (!narrowed.video && !narrowed.audio) return null;
      return [narrowed];
    }

    /* The constraints as the native call may see them: the
     * dictionary fixed as dictionaryArg fixes it, and a device
     * this site named by its namespaced id named by the
     * browser's own. */
    function mediaConstraintsArg(args) {
      dictionaryArg(['video', 'audio'])(args);
      var constraints = args[0];
      if (constraints && typeof constraints === 'object') {
        mapConstraintDeviceIds(constraints.video, rawDeviceId);
        mapConstraintDeviceIds(constraints.audio, rawDeviceId);
      }
    }
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'getUserMedia', o.MediaDevices, function (args) {
          return { features: mediaFeatures(args), partial: partialMediaArgs };
        }, null, mediaConstraintsArg, null, noteMediaStream);
    });
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'getDisplayMedia', o.MediaDevices, fixedFeatures(['display-capture']));
    });
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'getViewportMedia', o.MediaDevices, fixedFeatures(['display-capture']));
    });
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'selectAudioOutput', o.MediaDevices,
        fixedFeatures(['speaker-selection']), null, function (args) {
          dictionaryArg(['deviceId'])(args);
          if (args[0] && typeof args[0] === 'object' &&
              'deviceId' in args[0]) {
            args[0].deviceId = rawDeviceId(
              stringPosition(args[0].deviceId));
          }
        }, null, function (device) {
          mediaGrants.speaker = true;
          return siteDeviceInfo(device, mediaGrants);
        });
    });
    /* Choosing an output device directly is the same speaker-selection
     * request as the picker above, on both elements that offer it.
     * The device is named by the id this site was handed, so it
     * reaches the native call as the browser's own. */
    function sinkIdArg(args) {
      args[0] = rawDeviceId(stringPosition(args[0]));
    }
    install(function () {
      wrapPromiseMethod(o.HTMLMediaElement && o.HTMLMediaElement.prototype,
        'setSinkId', o.HTMLMediaElement,
        fixedFeatures(['speaker-selection']), null, sinkIdArg);
    });
    install(function () {
      wrapPromiseMethod(o.AudioContext && o.AudioContext.prototype,
        'setSinkId', o.AudioContext,
        fixedFeatures(['speaker-selection']), null, sinkIdArg);
    });
    /* The sink an element or context stands on, read back in
     * this site's form, as the enumeration handed it out. */
    install(function () {
      listForEach([o.HTMLMediaElement, o.AudioContext], function (ctor) {
        var proto = ctor && ctor.prototype;
        if (!proto) return;
        var desc = objectGetOwnPropertyDescriptor(proto, 'sinkId');
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        var nativeGet = desc.get;
        objectDefineProperty(proto, 'sinkId', {
          get: function () {
            var value = callFn(nativeGet, this);
            return typeof value === 'string'
              ? siteDeviceId(value) : value;
          },
          enumerable: desc.enumerable,
          configurable: true
        });
      });
    });
    /* A track's settings and capabilities name its device, and
     * its constraints name the device asked for: the ids cross
     * in this site's form in both directions, as the
     * enumeration's do. */
    install(function () {
      var proto = o.MediaStreamTrack && o.MediaStreamTrack.prototype;
      if (!proto) return;
      listForEach(['getSettings', 'getCapabilities'], function (key) {
        if (typeof proto[key] !== 'function') return;
        var nativeFn = proto[key];
        var wrapper = function () {
          if (!isInstance(this, NativeMediaStreamTrack)) {
            throw new NativeTypeError('Illegal invocation');
          }
          return siteSettingsIds(callFn(nativeFn, this));
        };
        installWrapper(proto, key, wrapper, wrapper);
      });
      if (typeof proto.getConstraints === 'function') {
        var nativeGetConstraints = proto.getConstraints;
        var getConstraints = function () {
          if (!isInstance(this, NativeMediaStreamTrack)) {
            throw new NativeTypeError('Illegal invocation');
          }
          var constraints = callFn(nativeGetConstraints, this);
          mapConstraintDeviceIds(constraints, siteDeviceId);
          return constraints;
        };
        installWrapper(proto, 'getConstraints',
          getConstraints, getConstraints);
      }
      if (typeof proto.applyConstraints === 'function') {
        var nativeApplyConstraints = proto.applyConstraints;
        var applyConstraints = function (constraints) {
          if (!isInstance(this, NativeMediaStreamTrack)) {
            return promiseReject(new NativeTypeError('Illegal invocation'));
          }
          var snapshot;
          try {
            snapshot = snapshotArg(constraints);
          } catch (err) {
            return promiseReject(err);
          }
          mapConstraintDeviceIds(snapshot, rawDeviceId);
          try {
            return promiseResolve(
              callFn(nativeApplyConstraints, this, snapshot));
          } catch (err) {
            return promiseReject(err);
          }
        };
        installWrapper(proto, 'applyConstraints',
          applyConstraints, applyConstraints);
      }
    });
    /* The device list is its own feature, not camera or microphone:
     * an always-allow for the list must not cover capturing from a
     * device. Labels appear once a media permission exists for the
     * proxy origin, which another site's grant can have created, so
     * the list is confirmed before it is handed over, and handed
     * over with this site's ids and only the labels this site's
     * own camera / microphone grant covers (siteDeviceInfo); a
     * denial is an empty list. The allowance is held for the
     * document (confirmPermission's session class), so a page
     * rebuilding its device picker is asked once. */
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'enumerateDevices', o.MediaDevices,
        fixedFeatures(['device-enumeration']), emptyDeviceList,
        null, null, function (devices) {
          return new NativePromise(function (resolve) {
            siteMediaGrants(function (grants) {
              resolve(listMap(devices, function (device) {
                return siteDeviceInfo(device, grants);
              }));
            });
          });
        });
    });
    /* Gamepads: getGamepads is synchronous, so it cannot wait for
     * the shell. While no gamepad is connected it answers natively
     * and asks for nothing; once one is present, the first call
     * starts the confirmation and answers with empty slots until
     * the shell allows it, and the allowance is then held for the
     * document. The connected / disconnected events are held back
     * the same way, so a page is not told a gamepad exists before
     * it may read it; a page that polls sees the gamepad once
     * allowed. A page that only listens for the events starts the
     * same confirmation from the event itself, judged by the
     * native list as a poll is, so a synthetic event with no
     * gamepad present asks for nothing; the event that started
     * the confirmation is still held, and the page reads the
     * gamepad by polling once allowed, as a polling page does.
     * Reading the native list to decide whether to ask exposes
     * nothing to the page: only empty slots cross until the
     * allowance. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto || typeof proto.getGamepads !== 'function') return;
      var nativeGetGamepads = proto.getGamepads;
      var gamepadAllowed = false;
      var gamepadAsking = false;
      var gamepadDeniedUntil = 0;
      function emptySlots(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) pushItem(out, null);
        return out;
      }
      function gamepadPresent(list) {
        for (var i = 0; i < list.length; i++) {
          if (list[i]) return true;
        }
        return false;
      }
      function askGamepad() {
        /* A page polls this in its animation loop: a denial is
         * held here for a while instead of re-asking on every
         * poll, on top of the shell's own block cooldown. */
        if (gamepadAsking || dateNow() < gamepadDeniedUntil) return;
        gamepadAsking = true;
        confirmAll(['gamepad'], function (allowed) {
          gamepadAsking = false;
          if (allowed) gamepadAllowed = true;
          else gamepadDeniedUntil = dateNow() + 30000;
        });
      }
      installWrapper(proto, 'getGamepads', function () {
        if (!isInstance(this, NativeNavigatorCtor)) {
          throw new NativeTypeError('Illegal invocation');
        }
        var list = callFn(nativeGetGamepads, this);
        if (gamepadAllowed) return list;
        if (!gamepadPresent(list)) return list;
        askGamepad();
        return emptySlots(list);
      }, function () { return []; });
      listForEach(['gamepadconnected', 'gamepaddisconnected'], function (type) {
        callFn(nativeAddEventListener, o, type, function (ev) {
          if (gamepadAllowed) return;
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === 'function') {
            ev.stopImmediatePropagation();
          }
          /* The event alone is the request a listening page
           * makes; a disconnected event with no gamepad left
           * present, and a synthetic event likewise, asks for
           * nothing. */
          try {
            if (gamepadPresent(callFn(nativeGetGamepads, nativeNavigator))) {
              askGamepad();
            }
          } catch (err) { /* no list to judge by */ }
        }, true);
      });
    });
    /* Legacy callback form, where a browser still has it. The
     * constraints are snapshotted before the shell is asked, and the
     * snapshot is what the native call receives. */
    listForEach(['getUserMedia', 'webkitGetUserMedia', 'mozGetUserMedia'], function (key) {
      install(function () {
        var navProto = o.Navigator && o.Navigator.prototype;
        if (!navProto || typeof navProto[key] !== 'function') return;
        var nativeLegacy = navProto[key];
        function legacyRun(that, constraints, success, error, stubOnly) {
          var snapshot;
          var features;
          try {
            snapshot = plainDictionary(constraints, ['video', 'audio']);
            if (snapshot && typeof snapshot === 'object') {
              mapConstraintDeviceIds(snapshot.video, rawDeviceId);
              mapConstraintDeviceIds(snapshot.audio, rawDeviceId);
            }
            features = mediaFeatures([snapshot]);
          } catch (err) {
            if (typeof error === 'function') {
              callFn(nativeSetTimeout, o, function () { error(err); }, 0);
            }
            return;
          }
          if (stubOnly) {
            if (typeof error === 'function') {
              callFn(nativeSetTimeout, o, function () {
                error(notAllowed(listJoin(features, ' and ')));
              }, 0);
            }
            return;
          }
          confirmPermission(features, function (outcome) {
            if (!outcome.allowed.length) {
              if (typeof error === 'function') error(notAllowed(listJoin(features, ' and ')));
              return;
            }
            var narrowed = outcome.denied.length
              ? partialMediaArgs([snapshot], outcome.allowed)
              : [snapshot];
            if (!narrowed) {
              if (typeof error === 'function') error(notAllowed(listJoin(features, ' and ')));
              return;
            }
            var again;
            try {
              again = mediaFeatures(narrowed);
            } catch (err) {
              if (typeof error === 'function') error(notAllowed(listJoin(features, ' and ')));
              return;
            }
            if (!sameRequest({ features: again },
              { features: outcome.allowed })) {
              if (typeof error === 'function') error(notAllowed(listJoin(features, ' and ')));
              return;
            }
            callFn(nativeLegacy, that, narrowed[0], function (stream) {
              noteMediaStream(stream);
              if (typeof success === 'function') success(stream);
            }, error);
          });
        }
        installWrapper(navProto, key,
          function (constraints, success, error) {
            legacyRun(this, constraints, success, error, false);
          },
          function (constraints, success, error) {
            legacyRun(this, constraints, success, error, true);
          });
      });
    });

    /* Geolocation: callback-shaped, with a watch id that must be
     * returned before the shell answers. The id handed out is this
     * patch's own; clearWatch maps it to the native watch once the
     * shell has allowed it, and cancels a watch still waiting. */
    install(function () {
      var geoProto = o.Geolocation && o.Geolocation.prototype;
      var geoErrorProto = o.GeolocationPositionError &&
        o.GeolocationPositionError.prototype;
      if (geoProto) {
        var nativeGetPosition = geoProto.getCurrentPosition;
        var nativeWatch = geoProto.watchPosition;
        var nativeClearWatch = geoProto.clearWatch;
        var geoError = function (code, message) {
          var e = {
            code: code,
            message: message,
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3
          };
          try {
            if (geoErrorProto) {
              objectSetPrototypeOf(e, geoErrorProto);
            }
          } catch (err) { /* a plain object still carries the shape */ }
          return e;
        };
        if (typeof nativeGetPosition === 'function') {
          installWrapper(geoProto, 'getCurrentPosition', function (success, error, options) {
            if (!isInstance(this, NativeGeolocation)) throw new NativeTypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new NativeTypeError('getCurrentPosition requires a success callback.');
            }
            var self = this;
            var snapshot = snapshotArg(options);
            var settled = false;
            var timer = null;
            /* The caller's timeout covers the wait for the shell too:
             * a prompt nobody answers is a timeout, not a hang. */
            if (snapshot && typeof snapshot.timeout === 'number' &&
                nativeIsFinite(snapshot.timeout) && snapshot.timeout >= 0) {
              timer = callFn(nativeSetTimeout, o, function () {
                if (settled) return;
                settled = true;
                if (typeof error === 'function') error(geoError(3, 'Timeout expired.'));
              }, snapshot.timeout);
            }
            confirmAll(['geolocation'], function (allowed) {
              if (settled) return;
              settled = true;
              if (timer !== null) callFn(nativeClearTimeout, o, timer);
              if (!allowed) {
                if (typeof error === 'function') {
                  error(geoError(1, 'The request to use geolocation was denied.'));
                }
                return;
              }
              try {
                callFn(nativeGetPosition, self, success, error, snapshot);
              } catch (err) {
                if (typeof error === 'function') error(geoError(2, 'Position unavailable.'));
              }
            });
          }, function (success, error) {
            if (!isInstance(this, NativeGeolocation)) throw new NativeTypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new NativeTypeError('getCurrentPosition requires a success callback.');
            }
            if (typeof error === 'function') {
              callFn(nativeSetTimeout, o, function () {
                error(geoError(1, 'The request to use geolocation was denied.'));
              }, 0);
            }
          });
        }
        if (typeof nativeWatch === 'function' && typeof nativeClearWatch === 'function') {
          var watchSeq = 0;
          var watches = objectCreate(null); // patch id -> { realId, cancelled }
          installWrapper(geoProto, 'watchPosition', function (success, error, options) {
            if (!isInstance(this, NativeGeolocation)) throw new NativeTypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new NativeTypeError('watchPosition requires a success callback.');
            }
            var self = this;
            var snapshot = snapshotArg(options);
            var id = ++watchSeq;
            var entry = { realId: null, cancelled: false, timer: null };
            watches[id] = entry;
            /* The caller's timeout covers the wait for the shell
             * too, as getCurrentPosition's does: a prompt nobody
             * answers is a timeout error, not a hang. A watch
             * timeout does not end the watch natively, so this
             * one does not either: the confirmation still stands,
             * an allow starts the native watch (whose own timeout
             * then covers its acquisition), and a denial after
             * the timeout error is a second error, as the
             * decision it reports is a second fact. */
            if (snapshot && typeof snapshot.timeout === 'number' &&
                nativeIsFinite(snapshot.timeout) && snapshot.timeout >= 0) {
              entry.timer = callFn(nativeSetTimeout, o, function () {
                entry.timer = null;
                if (entry.cancelled) return;
                if (typeof error === 'function') {
                  error(geoError(3, 'Timeout expired.'));
                }
              }, snapshot.timeout);
            }
            confirmAll(['geolocation'], function (allowed) {
              if (entry.timer !== null) {
                callFn(nativeClearTimeout, o, entry.timer);
                entry.timer = null;
              }
              if (entry.cancelled) return;
              if (!allowed) {
                delete watches[id];
                if (typeof error === 'function') {
                  error(geoError(1, 'The request to use geolocation was denied.'));
                }
                return;
              }
              try {
                entry.realId = callFn(nativeWatch, self, success, error, snapshot);
              } catch (err) {
                delete watches[id];
                if (typeof error === 'function') error(geoError(2, 'Position unavailable.'));
              }
            });
            return id;
          }, function (success, error) {
            if (!isInstance(this, NativeGeolocation)) throw new NativeTypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new NativeTypeError('watchPosition requires a success callback.');
            }
            /* No watch is started, so none is recorded: a stub
             * entry per call would accumulate for the document's
             * life. The id is still this patch's own. */
            var id = ++watchSeq;
            if (typeof error === 'function') {
              callFn(nativeSetTimeout, o, function () {
                error(geoError(1, 'The request to use geolocation was denied.'));
              }, 0);
            }
            return id;
          });
          installWrapper(geoProto, 'clearWatch', function (id) {
            if (!isInstance(this, NativeGeolocation)) throw new NativeTypeError('Illegal invocation');
            var entry = watches[id];
            if (!entry) {
              /* An id this patch did not hand out names no watch
               * of the page's: forwarding it natively could clear
               * a real watch whose native id happens to match. */
              return;
            }
            entry.cancelled = true;
            if (entry.timer !== null) {
              callFn(nativeClearTimeout, o, entry.timer);
              entry.timer = null;
            }
            delete watches[id];
            if (entry.realId !== null) callFn(nativeClearWatch, this, entry.realId);
          });
        }
      }
    });

    /* Clipboard read is prompted on. Write runs natively under the
     * browser's focus and gesture rules and is reported to the
     * shell, which names the real site: a write the user did not
     * expect is visible, without an asynchronous prompt spending
     * the gesture the write needs. */
    install(function () {
      var proto = o.Clipboard && o.Clipboard.prototype;
      if (!proto) return;
      listForEach(['write', 'writeText'], function (key) {
        if (typeof proto[key] !== 'function') return;
        var nativeWrite = proto[key];
        installWrapper(proto, key, function () {
          if (!isInstance(this, NativeClipboard)) {
            return promiseReject(new NativeTypeError('Illegal invocation'));
          }
          /* A cross-origin embed its page did not delegate
           * clipboard-write to cannot write, as natively. */
          if (delegationDenies('clipboard-write')) {
            return promiseReject(notAllowed('clipboard-write'));
          }
          var result;
          try {
            result = applyFn(nativeWrite, this, arguments);
          } catch (err) {
            return promiseReject(err);
          }
          return promiseThen(promiseResolve(result), function (value) {
            notifyShell('clipboard-write');
            return value;
          });
        }, function () {
          return promiseReject(notAllowed('clipboard-write'));
        });
      });
    });
    install(function () {
      wrapPromiseMethod(o.Clipboard && o.Clipboard.prototype, 'read',
        o.Clipboard, fixedFeatures(['clipboard-read']));
    });
    install(function () {
      wrapPromiseMethod(o.Clipboard && o.Clipboard.prototype, 'readText',
        o.Clipboard, fixedFeatures(['clipboard-read']));
    });

    /* Share: the browser's share sheet is the confirmation, and it
     * needs the page's transient activation, so no shell prompt
     * stands in front of it. What the wrapper fixes is the shared
     * URL: resolved against the real site, so a relative URL or
     * the page's own address shares the site's URL and never the
     * proxied one. The data is snapshotted in the form the native
     * conversion reads, files included by reference, and the
     * native call runs synchronously inside the activation. The
     * tab frame's allow delegation is what makes the API available
     * at all (web-share); without it the native call refuses. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto) return;
      function shareData(data) {
        var snapshot = plainDictionary(data,
          ['title', 'text', 'url', 'files']);
        if (snapshot && typeof snapshot === 'object') {
          listForEach(['title', 'text'], function (member) {
            if (member in snapshot) {
              snapshot[member] = stringPosition(snapshot[member]);
            }
          });
          if ('url' in snapshot && snapshot.url !== undefined) {
            var raw = NativeString(snapshot.url);
            var resolved = isOpaque() ? null : toAbsolute(raw);
            /* toAbsolute resolves against the real base the document
             * reports; a URL it cannot read as http(s) is handed on
             * as written for the native conversion to judge. */
            snapshot.url = resolved || raw;
          } else if (!isOpaque() &&
              ('title' in snapshot || 'text' in snapshot ||
               'files' in snapshot)) {
            /* No url named: the native call would share the
             * document's own address, which the browser holds in
             * proxied form, so the real address stands in its
             * place. An empty dictionary names nothing and keeps
             * the native refusal, as does an opaque document,
             * whose address is no site's to share. */
            var here = currentRealUrl();
            if (here && regexpTest(/^https?:$/, here.protocol)) {
              snapshot.url = here.href;
            }
          }
        }
        return snapshot;
      }
      if (typeof proto.share === 'function') {
        var nativeShare = proto.share;
        installWrapper(proto, 'share', function (data) {
          if (!isInstance(this, NativeNavigatorCtor)) {
            return promiseReject(new NativeTypeError('Illegal invocation'));
          }
          if (delegationDenies('web-share')) {
            return promiseReject(notAllowed('share'));
          }
          var snapshot;
          try {
            snapshot = shareData(data);
          } catch (err) {
            return promiseReject(err);
          }
          try {
            return promiseResolve(callFn(nativeShare, this, snapshot));
          } catch (err) {
            return promiseReject(err);
          }
        }, function () {
          return promiseReject(notAllowed('share'));
        });
      }
      if (typeof proto.canShare === 'function') {
        var nativeCanShare = proto.canShare;
        installWrapper(proto, 'canShare', function (data) {
          if (!isInstance(this, NativeNavigatorCtor)) {
            throw new NativeTypeError('Illegal invocation');
          }
          if (delegationDenies('web-share')) return false;
          return callFn(nativeCanShare, this, shareData(data));
        }, function () { return false; });
      }
    });

    /* Entering fullscreen is reported to the shell, which names
     * the real site: the browser's own fullscreen notice names the
     * proxy origin. The document whose fullscreen element is the
     * page's own element reports it; an ancestor document, whose
     * fullscreen element is the frame holding that page, does not
     * report it a second time. */
    install(function () {
      var wasFullscreen = false;
      var onFullscreenChange = function () {
        var el = fullscreenElementOf();
        if (el && localNameOf(el) !== 'iframe') {
          wasFullscreen = true;
          notifyShell('fullscreen');
        } else if (!el && wasFullscreen) {
          wasFullscreen = false;
          notifyShell('fullscreen-exit');
        }
      };
      callFn(nativeAddEventListener, patchDocument, 'fullscreenchange', onFullscreenChange);
      callFn(nativeAddEventListener, patchDocument, 'webkitfullscreenchange',
        onFullscreenChange);
    });

    /* A sequence of dictionaries a request is derived from (payment
     * method data, identity providers), fixed as an array of plain
     * dictionaries: a sequence given as any iterable is consumed
     * here, once, so the entries derived from are the entries the
     * native call receives. A value that is no sequence at all is
     * left for the native conversion to refuse. */
    function dictionarySequence(value, members) {
      if (!value || typeof value !== 'object') return value;
      var list;
      if (arrayIsArray(value)) {
        list = sliceOf(value);
      } else if (typeof NativeSymbol === 'function' && symbolIterator &&
          typeof value[symbolIterator] === 'function') {
        list = [];
        var iterator = value[symbolIterator]();
        var step;
        while (!(step = iterator.next()).done) {
          pushItem(list, step.value);
          if (list.length > 10000) {
            throw new NativeTypeError('The argument is too large to confirm.');
          }
        }
      } else {
        return value;
      }
      return listMap(list, function (entry) {
        return plainDictionary(entry, members);
      });
    }
    /* The origins a list of URL strings names, deduplicated and
     * sorted: the detail form a prompt and a stored grant compare.
     * A string that is no http(s) URL names no origin here; the
     * native call judges it itself. */
    function urlOrigins(values) {
      var origins = [];
      listForEach(values, function (value) {
        if (typeof value !== 'string') return;
        var absolute = toAbsolute(value);
        var origin = absolute ? originOf(absolute) : null;
        if (origin && indexOfOf(origins, origin) === -1) pushItem(origins, origin);
      });
      return listSort(origins);
    }

    /*
     * PaymentRequest. show is the payment request, and
     * canMakePayment / hasEnrolledInstrument look like mere reports,
     * but for a URL-form payment method the browser fetches that
     * method's manifest from the real URL itself - outside the
     * service worker, query and all - before either check answers.
     * The constructor is therefore wrapped to remember, per request,
     * the origins its URL-form methods name (standardized methods
     * like basic-card name none and fetch nothing): a check on a
     * request with no URL-form method runs natively with no prompt,
     * as before, and a check or show on one with them asks first,
     * naming those origins in the detail, so the manifest is fetched
     * directly only for hosts the user was shown. A request this
     * patch did not construct (the native constructor reached some
     * other way) names no origins here, so its checks and show ask
     * with no detail rather than fetch unconfirmed. The native
     * request itself is constructed from the snapshot, synchronously,
     * so its validation and brand are the native ones; a refused
     * check resolves false, as a check with no instrument to report
     * does, and a refused show rejects NotAllowedError.
     */
    install(function () {
      var NativePaymentRequest = o.PaymentRequest;
      if (typeof NativePaymentRequest !== 'function') return;
      var paymentDetails = new NativeWeakMap();
      function detailOf(request) {
        return stateHas(paymentDetails, request)
          ? stateGet(paymentDetails, request) : undefined;
      }
      function PaymentRequest(_methodData, _details, _options) {
        if (!new.target) {
          throw new NativeTypeError(
            "Failed to construct 'PaymentRequest': Please use the 'new' operator.");
        }
        var args = callFn(arraySlice, arguments);
        args[0] = dictionarySequence(args[0], ['supportedMethods', 'data']);
        if (arrayIsArray(args[0])) {
          listForEach(args[0], function (entry) {
            if (entry && typeof entry === 'object' &&
                'supportedMethods' in entry) {
              entry.supportedMethods = stringPosition(entry.supportedMethods);
            }
          });
        }
        var snapshot = snapshotArgs(args);
        /* Constructed under the caller's new.target, so a
         * subclass instance stands on the subclass prototype
         * with the native brand slots, as a browser's does;
         * the wrapper itself names the native constructor. */
        var request = reflectConstruct(NativePaymentRequest,
          [snapshot[0], snapshot[1], snapshot[2]],
          new.target === PaymentRequest
            ? NativePaymentRequest : new.target);
        var methods = arrayIsArray(snapshot[0])
          ? listMap(snapshot[0], function (entry) {
              return entry && typeof entry === 'object'
                ? entry.supportedMethods : undefined;
            }) : [];
        /* A modifier names its method the same way, and a
         * URL-form one is fetched the same way: its origin
         * stands in the detail beside the method data's. */
        var modifiers = snapshot[1] &&
          typeof snapshot[1] === 'object' &&
          arrayIsArray(snapshot[1].modifiers)
          ? snapshot[1].modifiers : [];
        listForEach(modifiers, function (modifier) {
          if (modifier && typeof modifier === 'object') {
            pushItem(methods, modifier.supportedMethods);
          }
        });
        var origins = urlOrigins(listFilter(methods, function (method) {
          /* Only an absolute URL is a URL-form method identifier; a
           * relative string is a standardized identifier the browser
           * does not fetch, however it resolves against the page. */
          return typeof method === 'string' && !!originOf(method);
        }));
        stateSet(paymentDetails, request,
          origins.length ? { paymentMethods: origins } : null);
        return request;
      }
      PaymentRequest.prototype = NativePaymentRequest.prototype;
      try {
        objectDefineProperty(PaymentRequest, 'length',
          { value: NativePaymentRequest.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      listForEach(objectGetOwnPropertyNames(NativePaymentRequest), function (key) {
        if (key === 'prototype' || key === 'length' || key === 'name') return;
        try {
          objectDefineProperty(PaymentRequest, key,
            objectGetOwnPropertyDescriptor(NativePaymentRequest, key));
        } catch (err) { /* ignore */ }
      });
      var installed = false;
      try {
        o.PaymentRequest = PaymentRequest;
        installed = o.PaymentRequest === PaymentRequest;
      } catch (err) { /* fall through to defineProperty */ }
      if (!installed) {
        try {
          objectDefineProperty(o, 'PaymentRequest', {
            value: PaymentRequest, writable: true, configurable: true
          });
        } catch (err) { /* requests stay unknown and ask unnamed */ }
      }
      if (o.PaymentRequest === PaymentRequest) {
        stampConstructor(NativePaymentRequest, PaymentRequest);
      }
      var proto = NativePaymentRequest.prototype;
      if (typeof proto.show === 'function') {
        var nativeShow = proto.show;
        installWrapper(proto, 'show', function () {
          if (!isInstance(this, NativePaymentRequest)) {
            return promiseReject(new NativeTypeError('Illegal invocation'));
          }
          var self = this;
          var snapshot;
          try {
            snapshot = snapshotArgs(callFn(arraySlice, arguments));
          } catch (err) {
            return promiseReject(err);
          }
          return new NativePromise(function (resolve, reject) {
            confirmAll(['payment'], detailOf(self) || null,
              function (allowed) {
                if (!allowed) {
                  reject(notAllowed('payment'));
                  return;
                }
                try {
                  resolve(applyFn(nativeShow, self, snapshot));
                } catch (err) { reject(err); }
              });
          });
        }, function () {
          return promiseReject(notAllowed('payment'));
        });
      }
      listForEach(['canMakePayment', 'hasEnrolledInstrument'], function (key) {
        if (typeof proto[key] !== 'function') return;
        var nativeCheck = proto[key];
        installWrapper(proto, key, function () {
          if (!isInstance(this, NativePaymentRequest)) {
            return promiseReject(new NativeTypeError('Illegal invocation'));
          }
          var self = this;
          var detail = detailOf(self);
          if (detail === null) {
            try {
              return promiseResolve(callFn(nativeCheck, self));
            } catch (err) {
              return promiseReject(err);
            }
          }
          return new NativePromise(function (resolve, reject) {
            confirmAll(['payment'], detail || null,
              function (allowed) {
                if (!allowed) {
                  resolve(false);
                  return;
                }
                try {
                  resolve(callFn(nativeCheck, self));
                } catch (err) { reject(err); }
              });
          });
        }, function () {
          return promiseResolve(false);
        });
      });
    });

    /* Credential Management and WebAuthn: a publicKey option is a
     * WebAuthn ceremony, an identity option a federated sign-in
     * (FedCM), an otp option a one-time code from a message
     * (WebOTP), and anything else (password, federated)
     * credential access for this origin. Each is its own feature,
     * so an always-allow for one never covers another. A denied
     * password or federated get resolves null, as a declined
     * credential picker does; the rest reject NotAllowedError, as
     * their native ceremonies do when refused. The options are
     * snapshotted, so a member added while the prompt is up cannot
     * turn one confirmation into another ceremony.
     *
     * Three of these ceremonies have no success path in a proxied
     * document and are refused before any prompt, in the error
     * form the native call itself answers with: a passkey
     * ceremony is bound to the document's origin, which here is
     * the proxy's, so the site's relying-party id fails the
     * browser's domain check (SecurityError) and an omitted id
     * would mint a credential for the proxy origin the site
     * cannot verify; a federated sign-in names the proxy origin
     * to the identity provider as the relying party and fails
     * retrieving a token (NetworkError); and a digital credential
     * request is denied by the tab frame's delegation, which no
     * prompt answer lifts (NotAllowedError). Prompting first
     * would ask the user to allow a request that then always
     * fails. A document whose real origin is this origin itself
     * is not proxied in that sense, and its passkey and federated
     * ceremonies prompt and run as usual. */
    function ceremonyUnavailable() {
      var real = currentRealUrl();
      if (!real) return false;
      try {
        return real.origin !== getLocation(o).origin;
      } catch (err) {
        return false;
      }
    }
    var credentialFeatures = function (kind) {
      return function (args) {
        var options = args[0];
        if (options && typeof options === 'object') {
          if (options.digital && kind !== 'store') {
            throw deniedError('NotAllowedError',
              "The 'digital-credentials-" + kind +
              "' feature is not enabled in this document.");
          }
          if (options.publicKey) {
            if (ceremonyUnavailable()) {
              throw deniedError('SecurityError',
                'This is an invalid domain.');
            }
            return [kind === 'get'
              ? 'publickey-credentials-get'
              : 'publickey-credentials-create'];
          }
          if (kind === 'get' && options.identity) {
            if (ceremonyUnavailable()) {
              throw deniedError('NetworkError',
                'Error retrieving a token.');
            }
            /* The browser connects to the identity provider itself
             * once this is allowed, so the prompt names the origins
             * the providers' config URLs resolve to. A provider
             * naming no readable http(s) config URL contributes no
             * origin; the native call refuses it itself. */
            var identity = options.identity;
            var providers = identity && typeof identity === 'object' &&
              arrayIsArray(identity.providers) ? identity.providers : [];
            return {
              features: ['identity-credentials-get'],
              detail: {
                identityProviders: urlOrigins(listMap(providers, function (provider) {
                    return provider && typeof provider === 'object'
                      ? provider.configURL : undefined;
                  }))
              }
            };
          }
          if (kind === 'get' && options.otp) {
            return ['otp-credentials'];
          }
        }
        return ['credential-management'];
      };
    };
    var credentialArgs = function (args) {
      args[0] = plainDictionary(args[0],
        ['publicKey', 'password', 'federated', 'otp', 'identity',
         'digital', 'mediation', 'signal']);
      if (args[0] && typeof args[0] === 'object' && 'mediation' in args[0]) {
        args[0].mediation = stringPosition(args[0].mediation);
      }
      /* The identity providers decide which origin the prompt names,
       * so they are fixed as plain dictionaries with their config
       * URLs converted once, as the payment method data is above. */
      if (args[0] && typeof args[0] === 'object' &&
          args[0].identity && typeof args[0].identity === 'object') {
        var identity = plainDictionary(args[0].identity,
          ['providers', 'context', 'mode']);
        identity.providers = dictionarySequence(identity.providers,
          ['configURL', 'clientId', 'nonce', 'loginHint', 'domainHint',
           'params', 'fields', 'accountLabel']);
        if (arrayIsArray(identity.providers)) {
          listForEach(identity.providers, function (provider) {
            if (provider && typeof provider === 'object' &&
                'configURL' in provider) {
              provider.configURL = stringPosition(provider.configURL);
            }
          });
        }
        listForEach(['context', 'mode'], function (member) {
          if (member in identity) {
            identity[member] = stringPosition(identity[member]);
          }
        });
        args[0].identity = identity;
      }
    };
    /*
     * A password or federated credential's iconURL is an address
     * the browser fetches as written when it shows the
     * credential, as a notification's icon is, so before the
     * native call it is fetched through the proxy and handed
     * over as a data: address, and dropped when it cannot be
     * fetched that way (browserImageUrl). The credential the
     * page is handed back carries the address it wrote on
     * create, and on get only a data: address or none: a stored
     * icon naming a real address - another site's, or the
     * browser's own autofill record for the shared proxy
     * origin - is not handed to the page. The credential store
     * itself stands on the proxy origin and is not namespaced
     * by site; what that leaves shared is stated in
     * SECURITY.md.
     */
    function isPasswordCredential(value) {
      return !!NativePasswordCredential &&
        isInstanceOf(value, NativePasswordCredential);
    }
    function isFederatedCredential(value) {
      return !!NativeFederatedCredential &&
        isInstanceOf(value, NativeFederatedCredential);
    }
    function siteCredential(credential, iconURL) {
      if (!isPasswordCredential(credential) &&
          !isFederatedCredential(credential)) {
        return credential;
      }
      var fields = {
        id: credential.id,
        type: credential.type,
        name: credential.name,
        iconURL: iconURL
      };
      if (isPasswordCredential(credential)) {
        fields.password = credential.password;
      } else {
        fields.provider = credential.provider;
        fields.protocol = credential.protocol;
      }
      var facade = objectCreate(objectGetPrototypeOf(credential));
      var descriptors = {};
      listForEach(objectKeys(fields), function (key) {
        descriptors[key] = {
          value: fields[key], enumerable: true
        };
      });
      objectDefineProperties(facade, descriptors);
      stateAdd(hostFacades, facade);
      return facade;
    }
    /* create's options with each icon resolved, on a copy: the
     * confirmed snapshot keeps the address the page wrote, for
     * the credential handed back. */
    function prepareCredentialCreate(args) {
      var options = args[0];
      if (!options || typeof options !== 'object') return args;
      var prepared = {};
      listForEach(objectKeys(options), function (key) {
        prepared[key] = options[key];
      });
      var jobs = listMap(['password', 'federated'], function (kind) {
        var credential = prepared[kind];
        if (!credential || typeof credential !== 'object' ||
            !('iconURL' in credential)) {
          return null;
        }
        var copy = {};
        listForEach(objectKeys(credential), function (key) {
          copy[key] = credential[key];
        });
        prepared[kind] = copy;
        return promiseThen(browserImageUrl(copy.iconURL),
          function (url) {
          if (url == null) delete copy.iconURL;
          else copy.iconURL = url;
        });
      });
      return promiseThen(promiseAll(jobs), function () {
        var out = sliceOf(args);
        out[0] = prepared;
        return out;
      });
    }
    /* store's credential rebuilt with its icon resolved. The
     * rebuild is unconditional: the credential the page hands
     * back may be the facade create or get returned, which
     * the native call brand-checks against. */
    function prepareCredentialStore(args) {
      var credential = args[0];
      if (!isPasswordCredential(credential) &&
          !isFederatedCredential(credential)) {
        return args;
      }
      return promiseThen(browserImageUrl(credential.iconURL),
        function (url) {
        var init = {
          id: credential.id,
          name: credential.name,
          iconURL: url || ''
        };
        var rebuilt;
        if (isPasswordCredential(credential)) {
          init.password = credential.password;
          rebuilt = new NativePasswordCredential(init);
        } else {
          init.provider = credential.provider;
          if (credential.protocol) init.protocol = credential.protocol;
          rebuilt = new NativeFederatedCredential(init);
        }
        var out = sliceOf(args);
        out[0] = rebuilt;
        return out;
      });
    }
    install(function () {
      wrapPromiseMethod(
        o.CredentialsContainer && o.CredentialsContainer.prototype, 'get',
        o.CredentialsContainer, credentialFeatures('get'),
        function (args) {
          var options = args[0];
          if (options && typeof options === 'object') {
            if (options.publicKey) {
              throw notAllowed('publickey-credentials-get');
            }
            if (options.identity) {
              throw notAllowed('identity-credentials-get');
            }
            if (options.otp) throw notAllowed('otp-credentials');
          }
          return null;
        }, credentialArgs, null, function (credential) {
          if (!credential || typeof credential !== 'object') {
            return credential;
          }
          var icon = credential.iconURL;
          return siteCredential(credential,
            typeof icon === 'string' && schemeOf(icon) === 'data:'
              ? icon : '');
        });
    });
    install(function () {
      wrapPromiseMethod(
        o.CredentialsContainer && o.CredentialsContainer.prototype, 'create',
        o.CredentialsContainer, credentialFeatures('create'), null,
        credentialArgs, prepareCredentialCreate,
        function (credential, snapshot) {
          var options = snapshot[0];
          var kind = options && typeof options === 'object'
            ? (options.password ? 'password'
              : options.federated ? 'federated' : null) : null;
          if (!kind || !credential) return credential;
          var written = options[kind] &&
            typeof options[kind] === 'object'
            ? options[kind].iconURL : undefined;
          return siteCredential(credential,
            typeof written === 'string' ? written : '');
        });
    });
    install(function () {
      wrapPromiseMethod(
        o.CredentialsContainer && o.CredentialsContainer.prototype, 'store',
        o.CredentialsContainer, credentialFeatures('store'), null,
        null, prepareCredentialStore);
    });
    /* The WebAuthn signal methods report credential state to the
     * authenticator; they are confirmed as credential creation, the
     * ceremony whose stored credentials they describe, and refused
     * with it where that ceremony cannot run. */
    listForEach(['signalAllAcceptedCredentials', 'signalCurrentUserDetails',
     'signalUnknownCredential'], function (key) {
      install(function () {
        wrapPromiseMethod(o.PublicKeyCredential, key, null,
          function () {
            if (ceremonyUnavailable()) {
              throw deniedError('SecurityError',
                'This is an invalid domain.');
            }
            return ['publickey-credentials-create'];
          });
      });
    });
    /* IdentityCredential.disconnect asks the browser to tell the
     * identity provider the account is disconnected: the browser
     * connects to the provider itself, as it does for a federated
     * sign-in, so it stands where credentials.get's identity form
     * stands - refused without a prompt where that ceremony cannot
     * run (the provider would be told the proxy origin is the
     * relying party), and confirmed as identity-credentials-get,
     * naming the provider's origin, where it can. */
    install(function () {
      wrapPromiseMethod(o.IdentityCredential, 'disconnect', null,
        function (args) {
          if (ceremonyUnavailable()) {
            throw deniedError('NetworkError',
              'Error disconnecting account.');
          }
          var options = args[0];
          return {
            features: ['identity-credentials-get'],
            detail: {
              identityProviders: urlOrigins([
                options && typeof options === 'object'
                  ? options.configURL : undefined
              ])
            }
          };
        }, null, function (args) {
          args[0] = plainDictionary(args[0],
            ['configURL', 'clientId', 'accountHint']);
          if (args[0] && typeof args[0] === 'object') {
            listForEach(['configURL', 'clientId', 'accountHint'], function (member) {
                if (member in args[0]) {
                  args[0][member] = stringPosition(args[0][member]);
                }
              });
          }
        });
    });
    /* navigator.credentials.preventSilentAccess sets the mediation
     * state for this origin: here that origin is the shell, shared
     * by every site, so one site calling it would change what a
     * silent credential request from another site answers. It
     * resolves without touching that state, as the app-badge
     * methods below resolve without badging the shell. */
    install(function () {
      var proto = o.CredentialsContainer &&
        o.CredentialsContainer.prototype;
      if (!proto || typeof proto.preventSilentAccess !== 'function') {
        return;
      }
      installWrapper(proto, 'preventSilentAccess', function () {
        if (!isInstance(this, NativeCredentialsContainer)) {
          return promiseReject(
            new NativeTypeError('Illegal invocation'));
        }
        return promiseResolve();
      }, function () { return promiseResolve(); });
    });
    /* navigator.login.setStatus only declares the site's login state
     * for federated credential prompts; the credential access itself
     * is confirmed at credentials.get, so declaring a state asks for
     * nothing here. */

    /* App badging: the badge stands on the installed app for this
     * origin, which here is the shell, shared by every site and
     * naming none of them, so a proxied page badging it would mark
     * the shell for a site the user cannot tell from the badge.
     * Both methods resolve without badging anything, as they do in
     * a browser tab with no installed app to badge; the contents
     * argument is still converted, so a value the native WebIDL
     * conversion refuses is refused here too. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto) return;
      listForEach(['setAppBadge', 'clearAppBadge'], function (key) {
        if (typeof proto[key] !== 'function') return;
        installWrapper(proto, key, function (contents) {
          if (!isInstance(this, NativeNavigatorCtor)) {
            return promiseReject(new NativeTypeError('Illegal invocation'));
          }
          if (key === 'setAppBadge' && contents !== undefined) {
            if (typeof contents === 'bigint') {
              return promiseReject(new NativeTypeError(
                'The provided value is not of type \'unsigned long long\'.'));
            }
            try {
              NativeNumber(contents);
            } catch (err) {
              return promiseReject(err);
            }
          }
          return promiseResolve();
        }, function () { return promiseResolve(); });
      });
    });

    /* The removals below share one form: delete the member,
     * and where deletion leaves it standing (an inherited or
     * non-configurable form), shadow it with undefined. A
     * member the browser does not have is left absent, never
     * defined into being. Presence is judged from descriptors
     * alone, never by reading the value: a getter standing on
     * the member could throw, and one throwing removal must
     * not stop the removals after it in the same section. */
    function removeMember(target, key) {
      if (!target) return;
      try { delete target[key]; } catch (err) {
        /* shadowed below */
      }
      try {
        var holder = target;
        var desc = null;
        while (holder && !desc) {
          desc = objectGetOwnPropertyDescriptor(holder, key);
          if (!desc) holder = objectGetPrototypeOf(holder);
        }
        if (!desc) return;
        /* A data member already standing undefined is removed
         * as it stands; an accessor is shadowed whatever its
         * getter would answer, unread. */
        if ('value' in desc && desc.value === undefined) return;
        objectDefineProperty(target, key, {
          value: undefined, writable: true, configurable: true
        });
      } catch (err) {
        /* neither deletable nor definable */
      }
    }

    /* Managed configuration: navigator.managed hands a page
     * the enterprise configuration an administrator set for
     * this origin, and here that origin is the shell, shared
     * by every site and naming none of them, so a proxied
     * page could read a configuration set for the shell
     * itself. There is no permission feature in the shell's
     * list to confirm it under. The property is removed
     * instead, as EyeDropper stands removed below: it is
     * absent in Firefox, so feature detection reads as it
     * does there; the price is that a site built to read its
     * managed configuration does not get one in a proxied
     * page. */
    install(function () {
      removeMember(o.Navigator && o.Navigator.prototype, 'managed');
    });

    /* Delegated ink, the virtual keyboard and vibration stand
     * removed the same way: navigator.ink.requestPresenter
     * hands the page an ink trail the browser draws over the
     * shell around the tab, navigator.virtualKeyboard shows
     * and hides the keyboard over the shell and reports its
     * geometry, and navigator.vibrate buzzes the device, each
     * with no permission feature in the shell's list to
     * confirm it under and no prompt naming the site. A
     * Permissions-Policy name does not stand in for one:
     * 'vibrate' is no feature a current Chromium recognises,
     * and a header naming it is ignored with a console
     * warning while the call still answers. All three are
     * absent in Firefox, so feature detection reads as it does
     * there; the price is that a page built on any of them
     * does not get it in a proxied page. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      listForEach(['ink', 'virtualKeyboard', 'vibrate'],
        function (key) { removeMember(proto, key); });
    });

    /* Protocol handler registration: the vendor replaces both
     * methods with no-ops, so a handler is never registered for
     * the proxy origin. Left there, an invalid scheme or a
     * cross-origin handler address is silently accepted where a
     * browser tab refuses it. Both calls are judged as the
     * native call judges them against the site's own origin -
     * the scheme syntax, the scheme allowlist (or a web+
     * scheme), a handler address carrying %s on the site's
     * origin - and a valid call then stands as the no-op it is:
     * nothing is registered or unregistered, and the scheme is
     * never handed to the site. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto ||
          typeof proto.registerProtocolHandler !== 'function') return;
      var HANDLER_SCHEMES = {
        bitcoin: true, geo: true, im: true, irc: true, ircs: true,
        magnet: true, mailto: true, matrix: true, mms: true,
        news: true, nntp: true, openpgp4fpr: true, sip: true,
        sms: true, smsto: true, ssh: true, tel: true, urn: true,
        webcal: true, xmpp: true
      };
      function judgeProtocolHandler(method, thisArg, args) {
        if (!isInstance(thisArg, NativeNavigatorCtor)) {
          throw new NativeTypeError('Illegal invocation');
        }
        if (args.length < 2) {
          throw new NativeTypeError(
            "Failed to execute '" + method + "' on 'Navigator': " +
            '2 arguments required, but only ' + args.length +
            ' present.');
        }
        var scheme = args[0];
        var url = args[1];
        if (typeof scheme === 'symbol' ||
            typeof url === 'symbol') {
          throw new NativeTypeError(
            "Failed to execute '" + method + "' on 'Navigator': " +
            'Cannot convert a Symbol value to a string');
        }
        scheme = NativeString(scheme);
        url = NativeString(url);
        if (!regexpTest(/^[A-Za-z][A-Za-z0-9+.-]*$/, scheme)) {
          throw deniedError('SecurityError',
            "Failed to execute '" + method + "' on " +
            "'Navigator': The scheme name '" + scheme +
            "' is not allowed by URI syntax (RFC3986).");
        }
        var lower = stringToLowerCase(scheme);
        if (!HANDLER_SCHEMES[lower] &&
            indexOfOf(lower, 'web+') !== 0) {
          throw deniedError('SecurityError',
            "Failed to execute '" + method + "' on " +
            "'Navigator': The scheme '" + scheme +
            "' doesn't belong to the scheme allowlist. Please " +
            "prefix non-allowlisted schemes with the string 'web+'.");
        }
        var real = currentRealUrl();
        var handler;
        try {
          handler = new NativeURL(url, real ? real.href : undefined);
        } catch (err) {
          throw deniedError('SyntaxError',
            "Failed to execute '" + method + "' on " +
            "'Navigator': The url provided ('" + url +
            "') is not a valid URL.");
        }
        if (indexOfOf(handler.href, '%s') === -1) {
          throw deniedError('SyntaxError',
            "Failed to execute '" + method + "' on " +
            "'Navigator': The url provided ('" + handler.href +
            "') does not contain '%s'.");
        }
        if (!real || handler.origin !== real.origin) {
          throw deniedError('SecurityError',
            "Failed to execute '" + method + "' on " +
            "'Navigator': Can only register custom handler in " +
            "the document's origin.");
        }
        return undefined;
      }
      listForEach(['registerProtocolHandler', 'unregisterProtocolHandler'], function (method) {
          if (typeof proto[method] !== 'function') return;
          installWrapper(proto, method, function () {
            return judgeProtocolHandler(method, this, arguments);
          }, function () { return undefined; });
        });
    });

    /* MIDI access, with sysex named in the detail: sysex is the
     * wider grant, and the shell can show and store it separately
     * from plain MIDI access. */
    install(function () {
      wrapPromiseMethod(o.Navigator && o.Navigator.prototype,
        'requestMIDIAccess', o.Navigator, function (args) {
          var options = args[0];
          return {
            features: ['midi'],
            detail: { sysex: !!(options && typeof options === 'object' && options.sysex) }
          };
        }, null, dictionaryArg(['sysex']));
    });
    /* Encrypted media is allowed for the session, unless a
     * configuration requires a persistent identifier or a
     * distinctive identifier: that form can name this device to
     * the site across visits, so it is prompted on like any other
     * identifying request. The configurations are snapshotted and
     * the request re-derived from the snapshot, so the form that
     * was allowed is the form the native call receives. */
    install(function () {
      wrapPromiseMethod(o.Navigator && o.Navigator.prototype,
        'requestMediaKeySystemAccess', o.Navigator, function (args) {
          var configs = arrayIsArray(args[1]) ? args[1] : [];
          var identifying = listSome(configs, function (config) {
            return !!config && typeof config === 'object' &&
              (config.persistentState === 'required' ||
               config.distinctiveIdentifier === 'required');
          });
          return {
            features: ['encrypted-media'],
            policy: identifying ? 'prompt' : null
          };
        }, null, function (args) {
          args[0] = stringPosition(args[0]);
          /* A sequence given as any iterable is fixed as an array,
           * so the configurations derived from are the ones the
           * native call receives. */
          if (args[1] && typeof args[1] === 'object' &&
              !arrayIsArray(args[1]) &&
              typeof NativeSymbol === 'function' && symbolIterator &&
              typeof args[1][symbolIterator] === 'function') {
            args[1] = arrayFrom(args[1]);
            if (args[1].length > 10000) {
              throw new NativeTypeError('The argument is too large to confirm.');
            }
          }
          if (arrayIsArray(args[1])) {
            args[1] = listMap(args[1], function (config) {
              var copy = plainDictionary(config,
                ['persistentState', 'distinctiveIdentifier',
                 'sessionTypes', 'initDataTypes',
                 'audioCapabilities', 'videoCapabilities']);
              if (copy && typeof copy === 'object') {
                listForEach(['persistentState', 'distinctiveIdentifier'], function (member) {
                    if (member in copy) {
                      copy[member] = stringPosition(copy[member]);
                    }
                  });
              }
              return copy;
            });
          }
        });
    });

    /* Battery: refused outright, in the form a permissions
     * policy that denies the battery feature answers with, since
     * the delegation and header denial alone do not stop a
     * browser that does not gate getBattery on the policy. The
     * method stays present where the browser has it, so feature
     * detection reads as it does on a policy-denied page; no
     * BatteryManager is ever handed out, so its level, charging
     * state and change events stay unread. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto || typeof proto.getBattery !== 'function') return;
      installWrapper(proto, 'getBattery', function () {
        if (!isInstance(this, NativeNavigatorCtor)) {
          return promiseReject(new NativeTypeError('Illegal invocation'));
        }
        return promiseReject(notAllowed('battery'));
      }, function () {
        return promiseReject(notAllowed('battery'));
      });
    });

    /*
     * Four APIs are removed outright rather than gated, as
     * IdleDetector stands removed in a proxied document.
     *
     * XSLTProcessor: the browser itself fetches a stylesheet's
     * xsl:include and xsl:import hrefs when the sheet is
     * imported, cross-origin and outside the service worker,
     * so a sheet naming a real address sends the browser to
     * it directly; document() loads through the same channel.
     * Scrubbing the sheet handed to importStylesheet cannot
     * hold the line, because an included sheet is fetched by
     * the browser and its own includes are never seen here.
     * The constructor is absent in Chromium, so a page's
     * feature detection reads in Firefox as it does there;
     * the price is that XSLT transforms do not run in a
     * proxied page at all.
     *
     * NDEFReader (Web NFC): there is no permission feature in
     * the shell's list to confirm it under, and no
     * Permissions-Policy name in the tab frame's delegation
     * to deny it with, so left standing it would ask the
     * browser under the shared proxy origin with no shell
     * prompt naming the site. Gating it would take a new
     * feature through the settings and dialog wording, not a
     * wrapper alone. It is absent on desktop browsers, so
     * feature detection reads as it does there; the price is
     * that NFC does not work in a proxied page where the
     * browser has it. Its permissions.query name answers
     * denied below, as battery's does.
     *
     * EyeDropper: open() hands the page the colour of any
     * pixel the user picks on the screen, the shell around
     * the tab included, under no shell prompt naming the
     * site; there is no permission feature in the shell's
     * list to confirm it under. It is absent in Firefox and
     * Safari, so feature detection reads as it does there;
     * the price is that a colour picker built on it does not
     * work in a proxied page where the browser has it.
     *
     * FileSystemObserver: observe() reports changes to a
     * file or directory handle with no shell prompt naming
     * the site, and there is no permission feature in the
     * shell's list to confirm it under. It is absent in
     * Firefox, so feature detection reads as it does there;
     * the price is that a page watching a handle for changes
     * does not get those reports in a proxied page where
     * the browser has it.
     */
    install(function () {
      listForEach(['XSLTProcessor', 'NDEFReader', 'EyeDropper',
        'FileSystemObserver'], function (name) {
        removeMember(o, name);
      });
    });

    /* ariaNotify: the aria-notify feature stands denied in
     * the tab frame's delegation and the Permissions-Policy
     * header, but a browser that does not gate the method on
     * that policy still announces through it, so the method
     * is removed from the two prototypes that carry it, as
     * EyeDropper stands removed above. Feature detection
     * reads as it does in a browser without the method; the
     * price is that a page's live-region announcements
     * through ariaNotify do not reach assistive technology
     * in a proxied page. */
    install(function () {
      listForEach([o.Element, o.Document], function (ctor) {
        removeMember(ctor && ctor.prototype, 'ariaNotify');
      });
    });

    /* Streaming HTML insertion (streamHTMLUnsafe and
     * streamAppendHTMLUnsafe, on Element and ShadowRoot): the
     * browser's parser inserts each chunk as it arrives, so a
     * destination in the markup - an image, link, frame, form
     * or stylesheet naming the real address - loads directly
     * and an event handler attribute stands as written, across
     * no rewriting hook; scrubbing after insertion races the
     * load the chunk already started. Buffering the whole
     * stream and inserting it rewritten at close would keep
     * the name while losing the thing itself: nothing renders
     * progressively, a mid-stream read sees none of it, an
     * abort discards what a browser keeps, and an append has
     * no context-faithful rewritten form for every element
     * and shadow root it can target. The methods are removed
     * instead, as EyeDropper stands removed above: they are
     * absent in Firefox, so feature detection reads as it
     * does there and a page falls back to innerHTML or
     * setHTMLUnsafe, whose markup stands rewritten; the
     * price is that a page requiring the streaming form does
     * not render that content in a proxied page. */
    install(function () {
      listForEach([o.Element, o.ShadowRoot], function (ctor) {
        listForEach(['streamHTMLUnsafe', 'streamAppendHTMLUnsafe'],
          function (key) {
            removeMember(ctor && ctor.prototype, key);
          });
      });
    });

    /* HTML-in-Canvas (drawElementImage on both 2D contexts,
     * captureElementImage on the canvas): the methods paint a
     * live element into a canvas the page reads back, a nested
     * frame included. A nested frame here is physically
     * same-origin with its embedder - both stand on the proxy
     * origin - however unrelated the sites they name, so the
     * painting is not tainted by the logical cross-site
     * boundary and the embedder reads the nested site's pixels
     * outright. No scrubbing of the element argument can tell
     * the page's own subtree from a nested document's, so the
     * methods are removed, as EyeDropper stands removed
     * above: they are absent in Firefox and Safari, so feature
     * detection reads as it does there; the price is that a
     * page painting its own elements into a canvas does not
     * get that in a proxied page. The layoutsubtree attribute
     * alone paints nothing a page can read once the methods
     * stand removed, and stands as written. */
    install(function () {
      removeMember(o.CanvasRenderingContext2D &&
        o.CanvasRenderingContext2D.prototype, 'drawElementImage');
      removeMember(o.OffscreenCanvasRenderingContext2D &&
        o.OffscreenCanvasRenderingContext2D.prototype,
        'drawElementImage');
      removeMember(o.HTMLCanvasElement &&
        o.HTMLCanvasElement.prototype, 'captureElementImage');
    });

    /* Remote playback: video.remote.prompt() opens the
     * browser's device picker under the shared proxy origin,
     * naming no site, and hands the media to a remote device;
     * watchAvailability reports the devices around the user
     * the same way, and webkitShowPlaybackTargetPicker is the
     * same picker under its WebKit name. There is no
     * permission feature in the shell's list to confirm any
     * of it under, as there is none for the Presentation API,
     * which stands removed the same way. The constructor, the
     * remote accessor and the picker are removed: all are
     * absent in Firefox, so feature detection reads as it
     * does there; the price is that a page cannot send its
     * media to a remote device from a proxied page. */
    install(function () {
      removeMember(o, 'RemotePlayback');
      removeMember(o.HTMLMediaElement &&
        o.HTMLMediaElement.prototype, 'remote');
      removeMember(o.HTMLMediaElement &&
        o.HTMLMediaElement.prototype,
        'webkitShowPlaybackTargetPicker');
      removeMember(o.HTMLVideoElement &&
        o.HTMLVideoElement.prototype,
        'webkitShowPlaybackTargetPicker');
    });

    /* Installed-app state of the shell origin:
     * getInstalledRelatedApps answers which related apps are
     * installed for this origin, launchQueue hands over the
     * launches and files an installed app for this origin is
     * opened with, and crashReport writes report data stored
     * under this origin. Here that origin is the shell,
     * shared by every site and naming none of them, so a
     * proxied page would read and write the shell's own
     * installed-app state, with no permission feature in the
     * shell's list to confirm it under. All three are
     * removed, as navigator.managed stands removed above:
     * they are absent in Firefox, so feature detection reads
     * as it does there; the price is that a page built on
     * any of them does not get it in a proxied page. */
    install(function () {
      removeMember(o.Navigator && o.Navigator.prototype,
        'getInstalledRelatedApps');
      removeMember(o, 'launchQueue');
      removeMember(o, 'crashReport');
    });

    /* Device pickers: a shell denial is the picker being cancelled
     * (NotFoundError). The getDevices / getPorts lists are gated
     * too: they hand back usable devices a previous grant made
     * available to this origin, so an ungated list would bypass the
     * prompt for the device itself. A denial there is an empty
     * list, as if nothing had been granted. */
    install(function () {
      wrapPromiseMethod(o.USB && o.USB.prototype, 'requestDevice', o.USB,
        fixedFeatures(['usb']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.USB && o.USB.prototype, 'getDevices', o.USB,
        fixedFeatures(['usb']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.Serial && o.Serial.prototype, 'requestPort', o.Serial,
        fixedFeatures(['serial']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.Serial && o.Serial.prototype, 'getPorts', o.Serial,
        fixedFeatures(['serial']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.HID && o.HID.prototype, 'requestDevice', o.HID,
        fixedFeatures(['hid']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.HID && o.HID.prototype, 'getDevices', o.HID,
        fixedFeatures(['hid']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.Bluetooth && o.Bluetooth.prototype, 'requestDevice',
        o.Bluetooth, fixedFeatures(['bluetooth']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.Bluetooth && o.Bluetooth.prototype, 'getDevices',
        o.Bluetooth, fixedFeatures(['bluetooth']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.Bluetooth && o.Bluetooth.prototype, 'requestLEScan',
        o.Bluetooth, fixedFeatures(['bluetooth']));
    });
    /* The availability check names the same hardware the picker
     * does, so it is gated as the picker is; a denial reads as
     * no adapter available. */
    install(function () {
      wrapPromiseMethod(o.Bluetooth && o.Bluetooth.prototype,
        'getAvailability', o.Bluetooth, fixedFeatures(['bluetooth']),
        function () { return false; });
    });

    /* Device connect / disconnect events are held back outright.
     * The event hands over a usable device or port a grant made
     * available to the shared proxy origin, so delivered as
     * written it lets a site open a device another site was
     * granted, with no prompt naming this site - the lists above
     * are gated for exactly that hand-over. Unlike gamepads,
     * whose allowance is held for the document, usb / serial /
     * hid are prompted on every call, so no document allowance
     * stands for an event to be let through under, and an event
     * arriving unasked cannot prompt. The price is that a site
     * is not told when a device it may use connects or
     * disconnects; it finds the device through the gated list
     * or picker, as it does before any grant. The listener is
     * registered before page scripts run, on the device object
     * itself, so a page listener and an onconnect / ondisconnect
     * handler alike stand after it in the dispatch order. */
    install(function () {
      var nav = nativeNavigator;
      if (!nav) return;
      listForEach(['usb', 'serial', 'hid'], function (name) {
        var target;
        try { target = nav[name]; } catch (err) { return; }
        if (!target) return;
        listForEach(['connect', 'disconnect'], function (type) {
          callFn(nativeAddEventListener, target, type, function (ev) {
            ev.stopPropagation();
            if (typeof ev.stopImmediatePropagation === 'function') {
              ev.stopImmediatePropagation();
            }
          }, true);
        });
      });
    });

    /* The change events beside those devices are held the same
     * way: clipboardchange tells a site the user copied
     * something - in another site or in the shell - while
     * reading the clipboard is prompted on, the XR devicechange
     * tells it an immersive device came or went while a
     * session is prompted on, and Bluetooth
     * availabilitychanged tells it the adapter's state while
     * the availability check itself is prompted on. An event
     * arriving unasked cannot prompt, and no document
     * allowance stands for any of the three to be let through
     * under, so each is held outright, on its target before
     * page scripts run, as the connect events above stand.
     * The price is that a site is not told when any of the
     * three changes; it learns through the gated call, as it
     * does before any grant. */
    install(function () {
      var nav = nativeNavigator;
      if (!nav) return;
      listForEach([
        ['clipboard', 'clipboardchange'],
        ['xr', 'devicechange'],
        ['bluetooth', 'availabilitychanged']
      ], function (pair) {
        var target;
        try { target = nav[pair[0]]; } catch (err) { return; }
        if (!target) return;
        callFn(nativeAddEventListener, target, pair[1], function (ev) {
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === 'function') {
            ev.stopImmediatePropagation();
          }
        }, true);
      });
    });

    /* The media devicechange stands beside those: it tells a
     * site a camera or microphone came or went while the device
     * list itself is confirmed before it is handed over. The
     * list's allowance is held for the document, so the event is
     * held only until that allowance stands, as the gamepad and
     * sensor events are held until theirs; a site that has not
     * enumerated in this document is not told, and learns
     * through the gated list, as it does before any grant. */
    install(function () {
      var nav = nativeNavigator;
      var target;
      try { target = nav && nav.mediaDevices; } catch (err) { return; }
      if (!target) return;
      callFn(nativeAddEventListener, target, 'devicechange', function (ev) {
        if (sessionGrants[sessionGrantKey(['device-enumeration'], null)]) {
          return;
        }
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === 'function') {
          ev.stopImmediatePropagation();
        }
      }, true);
    });

    /* Idle detection has no wrap here: the vendor bundle deletes
     * IdleDetector in window scope, so no request API stands to
     * gate. The idle-detection feature name stays in the shell's
     * list for its permissions.query answer alone (denied, below),
     * so the browser's proxy-origin state never answers for it. */
    /* Device motion / orientation: the request API (the iOS form,
     * which Chromium also carries) is confirmed as its feature, a
     * denial resolving 'denied' as the native call does, and the
     * events themselves are held back until that request is
     * allowed in this document. Neither feature has a
     * Permissions-Policy name, so the tab frame's delegation
     * cannot deny them, and in a browser that does not gate the
     * events on a policy (iOS Safari among them) a listener alone
     * would read sensor values a grant for another site made
     * available on the shared proxy origin, with no prompt naming
     * this site. The allowance is the shell's, held for the
     * document per feature: it stands from the allow, before the
     * native call answers, and a native denial still governs
     * whether the browser fires the events at all. The price is
     * that a site which never calls requestPermission receives
     * no such events in a proxied document - and, where the
     * browser has no request API to call (Firefox), neither does
     * any site. The listener is registered before page scripts
     * run, in the capture phase on the window the events are
     * fired at, so a page listener and an ondevicemotion /
     * ondeviceorientation handler alike stand after it in the
     * dispatch order, as the device connect events above stand
     * on their target. */
    install(function () {
      var sensorAllowed = {
        'device-motion': false, 'device-orientation': false
      };
      listForEach([
        ['devicemotion', 'device-motion'],
        ['deviceorientation', 'device-orientation'],
        ['deviceorientationabsolute', 'device-orientation'],
        ['compassneedscalibration', 'device-orientation']
      ], function (pair) {
        callFn(nativeAddEventListener, o, pair[0], function (ev) {
          if (sensorAllowed[pair[1]]) return;
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === 'function') {
            ev.stopImmediatePropagation();
          }
        }, true);
      });
      if (o.DeviceMotionEvent) {
        wrapPromiseMethod(o.DeviceMotionEvent, 'requestPermission', null,
          fixedFeatures(['device-motion']),
          function () { return 'denied'; }, null, function (args) {
            sensorAllowed['device-motion'] = true;
            return args;
          });
      }
      if (o.DeviceOrientationEvent) {
        wrapPromiseMethod(o.DeviceOrientationEvent, 'requestPermission',
          null, fixedFeatures(['device-orientation']),
          function () { return 'denied'; }, null, function (args) {
            sensorAllowed['device-orientation'] = true;
            return args;
          });
      }
    });

    install(function () {
      wrapPromiseMethod(o.WakeLock && o.WakeLock.prototype, 'request', o.WakeLock,
        fixedFeatures(['screen-wake-lock']));
    });
    /* Persistent storage: a denial is false, not a rejection. */
    install(function () {
      wrapPromiseMethod(o.StorageManager && o.StorageManager.prototype, 'persist',
        o.StorageManager, fixedFeatures(['persistent-storage']),
        function () { return false; });
    });
    /* Notifications through a service worker registration are
     * confirmed for the requesting site, as the constructor is:
     * showing one, reading the ones already shown (their titles
     * may be another site's, under the one proxy origin), and the
     * push subscription that lets a service worker show more.
     * A denial reads as no notifications and no subscription. */
    install(function () {
      wrapPromiseMethod(o.PushManager && o.PushManager.prototype, 'subscribe',
        o.PushManager, fixedFeatures(['notifications']));
    });
    install(function () {
      wrapPromiseMethod(o.PushManager && o.PushManager.prototype,
        'getSubscription', o.PushManager,
        fixedFeatures(['notifications']), function () { return null; });
    });
    install(function () {
      wrapPromiseMethod(o.PushManager && o.PushManager.prototype,
        'permissionState', o.PushManager,
        fixedFeatures(['notifications']), function () { return 'denied'; });
    });
    install(function () {
      wrapPromiseMethod(
        o.ServiceWorkerRegistration && o.ServiceWorkerRegistration.prototype,
        'showNotification', o.ServiceWorkerRegistration,
        fixedFeatures(['notifications']), null, function (args) {
          if (args[1] && typeof args[1] === 'object') {
            args[1] = namespaceNotificationTag(args[1]);
          }
        }, function (args) {
          /* The image addresses are fetched through the proxy and
           * handed over as data: form (browserImageUrl), after the
           * allow, so a refused notification fetches nothing. */
          if (!args[1] || typeof args[1] !== 'object') return args;
          return promiseThen(resolveNotificationOptions(args[1]),
            function (opts) {
              var prepared = sliceOf(args);
              prepared[1] = opts;
              return prepared;
            });
        });
    });
    /* One shown notification as the page may see it: a facade
     * on Notification's prototype carrying the native fields,
     * with the tag in the form the page wrote it. close and
     * the event handlers are the facade's own, as the
     * constructor facade's are; the native notification's
     * events are forwarded to it. An image address reads as
     * the native call was handed it - the data: form
     * resolveNotificationOptions made of the page's address -
     * not as the address the page wrote. */
    var nativeNotificationProto = o.Notification &&
      o.Notification.prototype;
    var notificationFacadeProto = null;
    function siteNotification(real, tag) {
      var facade = eventFacade(
        notificationFacadeProto || nativeNotificationProto);
      var fields = {
        title: real.title || '',
        dir: real.dir || 'auto',
        lang: real.lang || '',
        body: real.body || '',
        tag: tag,
        icon: real.icon || '',
        badge: real.badge || '',
        image: real.image || '',
        data: real.data === undefined ? null : real.data,
        renotify: !!real.renotify,
        requireInteraction: !!real.requireInteraction,
        silent: real.silent === undefined ? null : !!real.silent,
        vibrate: arrayIsArray(real.vibrate) ? sliceOf(real.vibrate) : [],
        timestamp: typeof real.timestamp === 'number'
          ? real.timestamp : 0,
        actions: arrayIsArray(real.actions) ? sliceOf(real.actions) : []
      };
      var descriptors = {};
      listForEach(objectKeys(fields), function (key) {
        descriptors[key] = {
          value: fields[key], enumerable: true
        };
      });
      descriptors.close = {
        value: function () {
          try { real.close(); } catch (err) { /* already closed */ }
        },
        writable: true
      };
      objectDefineProperties(facade, descriptors);
      listForEach(['click', 'show', 'error', 'close'], function (type) {
        defineEventHandler(facade, 'on' + type, type);
        try {
          real.addEventListener(type, function () {
            fireOnFacade(facade, type);
          });
        } catch (err) { /* no events to forward */ }
      });
      return facade;
    }
    install(function () {
      wrapPromiseMethod(
        o.ServiceWorkerRegistration && o.ServiceWorkerRegistration.prototype,
        'getNotifications', o.ServiceWorkerRegistration,
        fixedFeatures(['notifications']), emptyDeviceList, function (args) {
          /* Tags are namespaced by origin on the way in
           * (namespaceNotificationTag); a filter by tag names the
           * same namespaced tag. */
          var here = currentRealUrl();
          if (here && args[0] && typeof args[0] === 'object' &&
              typeof args[0].tag === 'string' && args[0].tag) {
            var filter = {};
            listForEach(objectKeys(args[0]), function (key) {
              filter[key] = args[0][key];
            });
            filter.tag = here.origin + '\n' + filter.tag;
            args[0] = filter;
          }
        }, null, function (list) {
          /* The registration stands on the shared proxy origin,
           * so the native list holds every site's notifications.
           * Only this site's - the tag carrying its origin, as
           * namespaceNotificationTag wrote it - are handed over,
           * with the origin stripped back off. An untagged
           * notification names no site and cannot be told apart
           * from another site's, so it is dropped with the rest:
           * a site reading back a notification it showed without
           * a tag does not find it. */
          var here = currentRealUrl();
          if (!here || !arrayIsArray(list)) return [];
          var prefix = here.origin + '\n';
          return listMap(listFilter(list, function (notification) {
            return notification &&
              typeof notification.tag === 'string' &&
              indexOfOf(notification.tag, prefix) === 0;
          }), function (notification) {
            return siteNotification(
              notification, sliceOf(notification.tag, prefix.length));
          });
        });
    });
    /* Immersive XR sessions, and an inline session asking for a
     * feature beyond the ones that read nothing off the device
     * (viewer, local and dom-overlay): an inline session with no
     * feature, or only those, asks for no sensor and needs no
     * confirmation. The required and optional session features
     * are named in the detail, since an optional feature such as
     * camera access is a wider grant than the session alone. */
    install(function () {
      wrapPromiseMethod(o.XRSystem && o.XRSystem.prototype, 'requestSession',
        o.XRSystem, function (args) {
          var options = args[1] && typeof args[1] === 'object' ? args[1] : {};
          if (args[0] === 'inline') {
            var asked = listConcat([], arrayIsArray(options.requiredFeatures)
                ? options.requiredFeatures : [],
              arrayIsArray(options.optionalFeatures)
                ? options.optionalFeatures : []);
            var wider = listSome(asked, function (feature) {
              return feature !== 'viewer' && feature !== 'local' &&
                feature !== 'dom-overlay';
            });
            if (!wider) return null;
          } else if (args[0] !== 'immersive-vr' &&
              args[0] !== 'immersive-ar') {
            return null;
          }
          return {
            features: ['xr-spatial-tracking'],
            detail: {
              xrMode: args[0],
              xrRequiredFeatures: arrayIsArray(options.requiredFeatures)
                ? options.requiredFeatures : [],
              xrOptionalFeatures: arrayIsArray(options.optionalFeatures)
                ? options.optionalFeatures : []
            }
          };
        }, null, function (args) {
          args[0] = stringPosition(args[0]);
          args[1] = plainDictionary(args[1],
            ['requiredFeatures', 'optionalFeatures']);
          if (args[1] && typeof args[1] === 'object') {
            if ('requiredFeatures' in args[1]) {
              args[1].requiredFeatures =
                sequencePosition(args[1].requiredFeatures);
            }
            if ('optionalFeatures' in args[1]) {
              args[1].optionalFeatures =
                sequencePosition(args[1].optionalFeatures);
            }
          }
        });
    });

    /* The support check for an immersive mode names the same
     * sensor access the session does, so it is gated as the
     * session is; an inline check asks for nothing and runs
     * natively. A denial reads as unsupported. */
    install(function () {
      wrapPromiseMethod(o.XRSystem && o.XRSystem.prototype,
        'isSessionSupported', o.XRSystem, function (args) {
          if (args[0] !== 'immersive-vr' && args[0] !== 'immersive-ar') {
            return null;
          }
          return {
            features: ['xr-spatial-tracking'],
            detail: {
              xrMode: args[0],
              xrRequiredFeatures: [],
              xrOptionalFeatures: []
            }
          };
        }, function () { return false; }, function (args) {
          args[0] = stringPosition(args[0]);
        });
    });

    /* Window-level request APIs, wrapped on the window itself. */
    install(function () {
      if (typeof o.queryLocalFonts !== 'function') return;
      var nativeQueryLocalFonts = o.queryLocalFonts;
      installWrapper(o, 'queryLocalFonts', function () {
        return gated(this, nativeQueryLocalFonts,
          callFn(arraySlice, arguments), ['local-fonts'],
          function () { throw notAllowed('local-fonts'); });
      }, function () {
        return promiseReject(notAllowed('local-fonts'));
      });
    });
    install(function () {
      if (typeof o.getScreenDetails !== 'function') return;
      var nativeGetScreenDetails = o.getScreenDetails;
      installWrapper(o, 'getScreenDetails', function () {
        return gated(this, nativeGetScreenDetails,
          callFn(arraySlice, arguments), ['window-management'],
          function () { throw notAllowed('window-management'); });
      }, function () {
        return promiseReject(notAllowed('window-management'));
      });
    });
    /* The sandbox tokens the vendor's removal of the sandbox
     * attribute would otherwise drop for these APIs:
     * allow-pointer-lock, allow-orientation-lock and
     * allow-storage-access-by-user-activation (the storage
     * request below). Each refusal reproduces the native
     * error shape and the order a browser judges in -
     * invocation and argument conversion before the sandbox
     * flag. allow-modals is judged at the dialogs below; it
     * does not govern a <dialog> element's showModal, which
     * stands native as a browser leaves it. */
    install(function () {
      var proto = o.Element && o.Element.prototype;
      if (!proto || typeof proto.requestPointerLock !== 'function') {
        return;
      }
      var nativeRequestPointerLock = proto.requestPointerLock;
      var sandboxError = function () {
        return deniedError('SecurityError',
          "Failed to execute 'requestPointerLock' on 'Element': " +
          "Blocked pointer lock on an element because the " +
          "element's frame is sandboxed and the " +
          "'allow-pointer-lock' permission is not set.");
      };
      installWrapper(proto, 'requestPointerLock', function (options) {
        if (sandboxAllows('allow-pointer-lock')) {
          return applyFn(nativeRequestPointerLock, this, arguments);
        }
        if (!isInstance(this, NativeElement)) {
          return promiseReject(new NativeTypeError(
            "Failed to execute 'requestPointerLock' on " +
            "'Element': Illegal invocation"));
        }
        if (options !== undefined && options !== null &&
            typeof options !== 'object' &&
            typeof options !== 'function') {
          return promiseReject(new NativeTypeError(
            "Failed to execute 'requestPointerLock' on " +
            "'Element': The provided value is not of type " +
            "'PointerLockOptions'."));
        }
        try {
          if (options !== undefined && options !== null) {
            void NativeBoolean(options.unadjustedMovement);
          }
        } catch (err) {
          return promiseReject(err);
        }
        var doc = null;
        try { doc = callFn(nativeOwnerDocument, this); }
        catch (err) { /* no event */ }
        /* The error event follows the rejection, as a
         * browser fires it. It is synthetic: no page script
         * can mint a trusted one. */
        callFn(nativeSetTimeout, o, function () {
          try {
            if (doc) {
              callFn(nativeDispatchEvent, doc,
                new NativeEvent('pointerlockerror'));
            }
          } catch (err) { /* the rejection stands */ }
        }, 0);
        if (!isConnectedOf(this)) {
          return promiseReject(deniedError('WrongDocumentError',
            "Failed to execute 'requestPointerLock' on " +
            "'Element': Target Element removed from DOM"));
        }
        return promiseReject(sandboxError());
      }, function () {
        return promiseReject(sandboxError());
      });
    });
    install(function () {
      var proto = o.ScreenOrientation && o.ScreenOrientation.prototype;
      if (!proto || typeof proto.lock !== 'function') return;
      var nativeLock = proto.lock;
      var LOCK_TYPES = {
        any: true, natural: true, landscape: true, portrait: true,
        'portrait-primary': true, 'portrait-secondary': true,
        'landscape-primary': true, 'landscape-secondary': true
      };
      var sandboxError = function () {
        return deniedError('SecurityError',
          "Failed to execute 'lock' on 'ScreenOrientation': " +
          'The window is sandboxed and lacks the ' +
          "'allow-orientation-lock' flag.");
      };
      installWrapper(proto, 'lock', function (value) {
        if (!isInstance(this, NativeScreenOrientation)) {
          return promiseReject(new NativeTypeError(
            "Failed to execute 'lock' on 'ScreenOrientation': " +
            'Illegal invocation'));
        }
        if (arguments.length === 0) {
          return promiseReject(new NativeTypeError(
            "Failed to execute 'lock' on 'ScreenOrientation': " +
            '1 argument required, but only 0 present.'));
        }
        var text;
        try {
          text = NativeString(value);
        } catch (err) {
          return promiseReject(new NativeTypeError(
            "Failed to execute 'lock' on 'ScreenOrientation': " +
            err.message));
        }
        if (!LOCK_TYPES[text]) {
          return promiseReject(new NativeTypeError(
            "Failed to execute 'lock' on 'ScreenOrientation': " +
            "The provided value '" + text + "' is not a valid " +
            'enum value of type OrientationLockType.'));
        }
        if (!sandboxAllows('allow-orientation-lock')) {
          return promiseReject(sandboxError());
        }
        return callFn(nativeLock, this, text);
      }, function () {
        return promiseReject(sandboxError());
      });
    });
    /* Whether this document's storage-access request has been
     * allowed, for the hasStorageAccess answers below: the
     * allowance stands from the shell's allow, before the native
     * call answers, as the sensor allowances above stand. */
    var storageAccessAllowed = false;
    install(function () {
      wrapPromiseMethod(o.Document && o.Document.prototype,
        'requestStorageAccess', o.Document, function (args) {
          /* A sandboxed document without the token is refused
           * before the shell prompt, as a browser refuses it:
           * the embedding site chose the restriction. */
          if (!sandboxAllows(
            'allow-storage-access-by-user-activation')) {
            throw deniedError('NotAllowedError',
              'requestStorageAccess not allowed');
          }
          var options = args[0];
          return {
            features: ['storage-access'],
            detail: { all: !!(options && typeof options === 'object' && options.all) }
          };
        }, null, dictionaryArg(['all']), function (args) {
          storageAccessAllowed = true;
          return args;
        });
    });
    /* The origin whose storage access is requested is named in the
     * detail, so the prompt can show which site's storage the page
     * is asking to reach. */
    install(function () {
      wrapPromiseMethod(o.Document && o.Document.prototype,
        'requestStorageAccessFor', o.Document, function (args) {
          if (!sandboxAllows(
            'allow-storage-access-by-user-activation')) {
            throw deniedError('NotAllowedError',
              'requestStorageAccess not allowed');
          }
          var target = typeof args[0] === 'string' ? originOf(args[0]) : null;
          return {
            features: ['storage-access'],
            detail: { storageAccessFor: target || '' }
          };
        }, null, function (args) {
          args[0] = stringPosition(args[0]);
        });
    });
    /* hasStorageAccess / hasUnpartitionedCookieAccess answer for
     * the embedding context judged for this document, not for the
     * shared proxy origin the native answers name - natively
     * every proxied document stands on that one origin and both
     * read true, a cross-site embed included. True at the top
     * and in a same-site embed, false in a third-party context
     * (cookieThirdParty, the context the cookie judge already
     * reads) until this document's storage-access request is
     * allowed, and false in a sandbox-opaque document, whose
     * cookies read empty. A stored always-allow reads false
     * until the document makes the request it covers, which then
     * runs unprompted; an allowance granted through
     * requestStorageAccessFor in the top document stands in that
     * document, not in the embed's, whose answer follows its own
     * request. The allowance does not widen the cookie set a
     * third-party context carries: the answers state the
     * permission, as permissions.query states it, and the set
     * itself stands as the cookie judge carries it. */
    listForEach(['hasStorageAccess', 'hasUnpartitionedCookieAccess'], function (key) {
        install(function () {
          var proto = o.Document && o.Document.prototype;
          if (!proto || typeof proto[key] !== 'function') return;
          installWrapper(proto, key, function () {
            if (!isInstance(this, NativeDocument)) {
              return promiseReject(
                new NativeTypeError('Illegal invocation'));
            }
            return promiseResolve(!sandboxOpaqueDocument() &&
              (!cookieThirdParty || storageAccessAllowed));
          }, function () {
            return promiseResolve(false);
          });
        });
      });

    /* Keyboard lock captures system keys for the page; it is
     * confirmed as window management, with the lock named in the
     * detail. Unlocking asks for nothing. */
    install(function () {
      wrapPromiseMethod(o.Keyboard && o.Keyboard.prototype, 'lock', o.Keyboard,
        function () {
          return {
            features: ['window-management'],
            detail: { keyboardLock: true }
          };
        });
    });

    /* A file system handle's permission request is confirmed as
     * persistent storage, with the access mode in the detail; a
     * denial resolves 'denied'. queryPermission answers 'prompt'
     * for the same reason permissions.query does below: the shell,
     * not the browser grant for the proxy origin, decides. */
    install(function () {
      wrapPromiseMethod(o.FileSystemHandle && o.FileSystemHandle.prototype,
        'requestPermission', o.FileSystemHandle, function (args) {
          var descriptor = args[0];
          var mode = descriptor && typeof descriptor === 'object'
            ? descriptor.mode : undefined;
          return {
            features: ['persistent-storage'],
            detail: {
              fileSystemAccess: mode === 'readwrite' ? 'readwrite' : 'read'
            }
          };
        }, function () { return 'denied'; }, function (args) {
          args[0] = plainDictionary(args[0], ['mode']);
          if (args[0] && typeof args[0] === 'object' && 'mode' in args[0]) {
            args[0].mode = stringPosition(args[0].mode);
          }
        });
    });
    install(function () {
      var proto = o.FileSystemHandle && o.FileSystemHandle.prototype;
      if (!proto || typeof proto.queryPermission !== 'function') return;
      installWrapper(proto, 'queryPermission', function (descriptor) {
        if (!isInstance(this, NativeFileSystemHandle)) {
          return promiseReject(new NativeTypeError('Illegal invocation'));
        }
        var snapshot;
        try {
          snapshot = plainDictionary(descriptor, ['mode']);
        } catch (err) {
          return promiseReject(err);
        }
        var mode = snapshot && typeof snapshot === 'object' && 'mode' in snapshot
          ? stringPosition(snapshot.mode) : undefined;
        if (mode !== undefined && mode !== 'read' && mode !== 'readwrite') {
          return promiseReject(new NativeTypeError(
            "The provided value '" + NativeString(mode) +
            "' is not a valid enum value of type FileSystemPermissionMode."));
        }
        return promiseResolve('prompt');
      }, function () { return promiseResolve('prompt'); });
    });

    /* The file system pickers are confirmed as file system
     * access, with the access mode in the detail: left
     * standing, a trusted click opened the browser's picker
     * under the shared proxy origin with no shell prompt
     * naming the site, and a directory readwrite grant the
     * browser records for that origin then stood for every
     * site. The native picker still decides what is handed
     * over, and a denial reads as the picker being cancelled.
     * The prompt is asynchronous, so the transient activation
     * the picker needs is the click's own, spent while the
     * prompt stands: measured in Chromium, the picker still
     * opens two seconds after the click and refuses at five
     * and a half, so a slow answer meets the native
     * SecurityError, as a device picker's does; an
     * always-allow answer prompts no more and the picker
     * opens on the click itself. */
    listForEach([
      ['showOpenFilePicker',
        ['types', 'excludeAcceptAllOption', 'multiple', 'id',
          'startIn', 'mode'], null],
      ['showSaveFilePicker',
        ['types', 'excludeAcceptAllOption', 'id', 'startIn',
          'suggestedName'], 'readwrite'],
      ['showDirectoryPicker', ['id', 'startIn', 'mode'], null]
    ], function (entry) {
      install(function () {
        wrapPromiseMethod(o, entry[0], o.Window, function (args) {
          var options = args[0];
          var mode = entry[2] || (options &&
            typeof options === 'object' &&
            options.mode === 'readwrite' ? 'readwrite' : 'read');
          return {
            features: ['file-system-access'],
            detail: { filePickerAccess: mode }
          };
        }, function () {
          throw deniedError('AbortError',
            'The user aborted a request.');
        }, function (args) {
          args[0] = plainDictionary(args[0], entry[1]);
          if (args[0] && typeof args[0] === 'object' &&
              'mode' in args[0]) {
            args[0].mode = stringPosition(args[0].mode);
          }
        });
      });
    });

    /* Speech recognition is microphone access with a start/stop shape:
     * start asks, a denial is the not-allowed error event, and a
     * stop / abort while the prompt is up cancels the pending start. */
    install(function () {
      var speechCtors = [];
      listForEach([o.SpeechRecognition, o.webkitSpeechRecognition], function (ctor) {
        if (typeof ctor === 'function' && indexOfOf(speechCtors, ctor) === -1) {
          pushItem(speechCtors, ctor);
        }
      });
      listForEach(speechCtors, function (ctor) {
        install(function () {
          var proto = ctor.prototype;
          if (!proto || typeof proto.start !== 'function') return;
          var nativeStart = proto.start;
          var nativeStop = proto.stop;
          var nativeAbort = proto.abort;
          /* instance -> { cancelled, running }: a start stands
           * from the call until its denial, its cancellation, or
           * the recognition's own end event, so a second start
           * while the prompt is up and while recognition runs
           * alike throws InvalidStateError synchronously, as the
           * native call does, instead of asking again and
           * reporting the native throw as an error event. */
          var speechStarts = new NativeWeakMap();
          var fireSpeech = function (instance, type, errorName) {
            var ev;
            if (type === 'error') {
              try {
                ev = new NativeSpeechRecognitionErrorEvent('error',
                  { error: errorName, message: 'The request to use microphone was denied.' });
              } catch (err) {
                ev = new NativeEvent('error');
                objectDefineProperty(ev, 'error', { value: errorName });
                objectDefineProperty(ev, 'message',
                  { value: 'The request to use microphone was denied.' });
              }
            } else {
              ev = new NativeEvent(type);
            }
            try { callFn(nativeDispatchEvent, instance, ev); }
            catch (err) { /* ignore */ }
          };
          installWrapper(proto, 'start', function () {
            if (!isInstance(this, ctor)) throw new NativeTypeError('Illegal invocation');
            if (stateHas(speechStarts, this)) {
              throw deniedError('InvalidStateError', 'Speech recognition has already started.');
            }
            var self = this;
            var args = callFn(arraySlice, arguments);
            var state = { cancelled: false, running: false };
            stateSet(speechStarts, this, state);
            confirmAll(['microphone'], function (allowed) {
              if (state.cancelled) return;
              if (!allowed) {
                if (stateGet(speechStarts, self) === state) {
                  stateDelete(speechStarts, self);
                }
                fireSpeech(self, 'error', 'not-allowed');
                fireSpeech(self, 'end');
                return;
              }
              /* The recognition's own end event ends the start:
               * a synthetic one the page dispatches does not stop
               * recognition and must not free a second start (nor
               * spend the listener the real end needs). */
              var onEnd = function (ev) {
                if (!ev.isTrusted) return;
                callFn(nativeRemoveEventListener, self, 'end', onEnd);
                if (stateGet(speechStarts, self) === state) {
                  stateDelete(speechStarts, self);
                }
              };
              callFn(nativeAddEventListener, self, 'end', onEnd);
              try {
                applyFn(nativeStart, self, args);
                state.running = true;
              } catch (err) {
                callFn(nativeRemoveEventListener, self, 'end', onEnd);
                if (stateGet(speechStarts, self) === state) {
                  stateDelete(speechStarts, self);
                }
                fireSpeech(self, 'error', 'service-not-allowed');
                fireSpeech(self, 'end');
              }
            });
          }, function () {
            if (!isInstance(this, ctor)) throw new NativeTypeError('Illegal invocation');
            var self = this;
            callFn(nativeSetTimeout, o, function () {
              fireSpeech(self, 'error', 'not-allowed');
              fireSpeech(self, 'end');
            }, 0);
          });
          if (typeof nativeStop === 'function') {
            installWrapper(proto, 'stop', function () {
              var state = stateGet(speechStarts, this);
              if (state && !state.running) {
                state.cancelled = true;
                stateDelete(speechStarts, this);
                var self = this;
                callFn(nativeSetTimeout, o, function () { fireSpeech(self, 'end'); }, 0);
                return;
              }
              return applyFn(nativeStop, this, arguments);
            });
          }
          if (typeof nativeAbort === 'function') {
            installWrapper(proto, 'abort', function () {
              var state = stateGet(speechStarts, this);
              if (state && !state.running) {
                state.cancelled = true;
                stateDelete(speechStarts, this);
                var self = this;
                callFn(nativeSetTimeout, o, function () {
                  fireSpeech(self, 'error', 'aborted');
                  fireSpeech(self, 'end');
                }, 0);
                return;
              }
              return applyFn(nativeAbort, this, arguments);
            });
          }
        });
      });
    });

    /* A grammar address is a load destination the browser's
     * speech service is handed as written, so an http(s) address
     * named through addFromUri or a SpeechGrammar src assignment
     * stands in proxied form, as a destination attribute does,
     * and reads back as the real address. A relative address
     * resolves against the site, as the native call resolves it
     * against the document. Another scheme (the data: address
     * addFromString makes included) stands as written. */
    install(function () {
      var grammarProxied = function (text) {
        if (typeof text !== 'string') return null;
        if (framePrefix && indexOfOf(text, framePrefix) === 0) {
          return text;
        }
        try {
          if (decodeProxied(text)) return text;
        } catch (err) { /* not a proxied address */ }
        var abs = toAbsolute(text);
        return abs ? proxiedTarget(abs) : null;
      };
      var listProto = o.SpeechGrammarList &&
        o.SpeechGrammarList.prototype;
      if (listProto && typeof listProto.addFromUri === 'function') {
        var nativeAddFromUri = listProto.addFromUri;
        installWrapper(listProto, 'addFromUri', function (uri, weight) {
          if (!isInstance(this, NativeSpeechGrammarList)) {
            throw new NativeTypeError('Illegal invocation');
          }
          if (!arguments.length || typeof uri === 'symbol') {
            return applyFn(nativeAddFromUri, this, arguments);
          }
          var text = stringPosition(uri);
          var converted = grammarProxied(text);
          return arguments.length === 1
            ? callFn(nativeAddFromUri, this, converted === null ? text : converted)
            : callFn(nativeAddFromUri, this, converted === null ? text : converted, weight);
        });
      }
      var grammarProto = o.SpeechGrammar && o.SpeechGrammar.prototype;
      var desc = grammarProto &&
        objectGetOwnPropertyDescriptor(grammarProto, 'src');
      if (!desc || typeof desc.get !== 'function' ||
          typeof desc.set !== 'function' || !desc.configurable) {
        return;
      }
      var nativeGet = desc.get;
      var nativeSet = desc.set;
      objectDefineProperty(grammarProto, 'src', {
        configurable: true,
        enumerable: desc.enumerable,
        get: function () {
          var value = callFn(nativeGet, this);
          if (typeof value !== 'string' || !value) return value;
          try {
            var real = decodeProxied(value);
            return real ? real.href : value;
          } catch (err) {
            return value;
          }
        },
        set: function (value) {
          if (typeof value === 'symbol') {
            callFn(nativeSet, this, value);
            return;
          }
          var text = stringPosition(value);
          var converted = text === undefined
            ? null : grammarProxied(text);
          callFn(nativeSet, this, converted === null ? text : converted);
        }
      });
    });

    /*
     * permissions.query reflects the shell's decision for this site,
     * never the browser's state for the proxy origin: a grant made
     * for one site must not read as this site's grant. A feature
     * allowed without a prompt answers 'granted' - the shell will
     * not ask; the native call still decides its own outcome -
     * with two exceptions whose blanket 'granted' would state
     * more than that: persistent storage, where 'granted' is the
     * browser's word for storage that is actually persisted, so
     * the answer follows persisted() for the shared origin and
     * is 'prompt' while persist() would still have to be asked
     * for; and encrypted media, whose identifying form is
     * prompted on and whose query descriptor cannot name a form,
     * so the answer is the shell's standing state for it, as for
     * a prompted feature. A feature whose allowance this
     * document already holds answers 'granted' too. Otherwise
     * the shell is asked through the bridge:
     *   permissionState({ opener, features, detail }, respond)
     * respond(state) is called exactly once, asynchronously, with
     * 'granted' when a stored always-allow entry covers the
     * request exactly, 'denied' while a block cooldown for it
     * runs, and 'prompt' otherwise. A stored entry never answers
     * 'granted' for an http origin: that origin is not
     * authenticated, so a grant stored for it could be exercised
     * by whoever answers for the host, and it is not reflected
     * here. Without the method the answer
     * is 'prompt', which leads a site that checks first to the
     * request API, where the shell asks. The returned status
     * carries that state, and a browser change event, a fresh
     * query and a shell decision for the feature in this document
     * each re-ask the shell before a change is forwarded, so the
     * state a handler reads is the shell's current one; a change
     * made elsewhere stands until one of those (confirmPermission
     * above). A feature this document's
     * delegation denies answers 'denied', as do battery, whose
     * request API is refused outright above, and the motion
     * sensors the delegation denies. Features outside the
     * confirmed set answer natively.
     */
    install(function () {
      var proto = o.Permissions && o.Permissions.prototype;
      if (!proto || typeof proto.query !== 'function') return;
      var nativeQuery = proto.query;
      /* Captured as the patch installs: a page deleting or
       * replacing IdleDetector / PermissionStatus afterwards
       * must not move the idle-detection answer or the facade
       * a query is handed. */
      var hasIdleDetector = !!o.IdleDetector;
      var permissionStatusProto = o.PermissionStatus &&
        o.PermissionStatus.prototype;
      /* The feature names are the shell's one definition
       * (common/config.js PERMISSION_FEATURES), handed over in boot:
       * this function runs in the page realm and cannot read the
       * shell's config. The query names that differ from the
       * feature they ask about are mapped to it. */
      var FEATURE_OF_QUERY = objectCreate(null);
      listForEach((boot.permissionFeatures || []), function (name) {
        FEATURE_OF_QUERY[name] = name;
      });
      FEATURE_OF_QUERY['payment-handler'] = 'payment';
      FEATURE_OF_QUERY.push = 'notifications';
      /* Not gated features: battery is refused outright, and the
       * motion sensors are denied by the tab frame's delegation,
       * so their query answers say so instead of the browser's
       * grant or prompt for the proxy origin. */
      FEATURE_OF_QUERY.battery = 'battery';
      /* Web NFC is removed above with no feature to confirm it
       * under; its query answers denied the same way. */
      FEATURE_OF_QUERY.nfc = 'nfc';
      FEATURE_OF_QUERY['ambient-light-sensor'] =
        'ambient-light-sensor';
      FEATURE_OF_QUERY.accelerometer = 'accelerometer';
      FEATURE_OF_QUERY.gyroscope = 'gyroscope';
      FEATURE_OF_QUERY.magnetometer = 'magnetometer';
      /* Query names whose grant is another feature's: background
       * sync rides on the notifications grant, and top-level
       * storage access on storage-access. Unmapped, they answered
       * with the proxy origin's native state - a grant another
       * site earned, readable without the shell prompt. */
      FEATURE_OF_QUERY['background-sync'] = 'notifications';
      FEATURE_OF_QUERY['periodic-background-sync'] = 'notifications';
      FEATURE_OF_QUERY['top-level-storage-access'] = 'storage-access';
      /* Query names with no shell feature of their own: mapped to
       * themselves, the shell answers prompt for a feature it does
       * not know, so a native grant on the proxy origin (a
       * background-fetch registration, a transient pointer or
       * keyboard lock) is not readable either. */
      FEATURE_OF_QUERY['background-fetch'] = 'background-fetch';
      FEATURE_OF_QUERY['pointer-lock'] = 'pointer-lock';
      FEATURE_OF_QUERY['keyboard-lock'] = 'keyboard-lock';
      /* A clipboard write runs natively under the browser's
       * gesture rules and is reported to the shell, with no
       * shell feature to store a grant under; mapped to itself
       * its query answers prompt, as the worker form answers,
       * instead of the proxy origin's native grant. */
      FEATURE_OF_QUERY['clipboard-write'] = 'clipboard-write';
      function shellPermissionState(feature, detail) {
        return new NativePromise(function (resolve) {
          if (!shell || isOpaque() ||
              typeof shell.permissionState !== 'function') {
            resolve('prompt');
            return;
          }
          var req = { opener: o, features: [feature] };
          if (detail) req.detail = detail;
          try {
            callShell('permissionState', [
              req,
              function (state) {
                if (state === 'granted') {
                  var cur = null;
                  try { cur = currentRealUrl(); } catch (err) { /* ignore */ }
                  resolve(cur && cur.protocol === 'https:'
                    ? 'granted' : 'prompt');
                  return;
                }
                resolve(state === 'denied' ? 'denied' : 'prompt');
              }
            ]);
          } catch (err) {
            resolve('prompt');
          }
        });
      }
      /* Captured as the patch installs, before page scripts run,
       * so a persisted() the page replaces cannot answer the
       * persistent-storage query for it. The storage manager is
       * the shared origin's, as persist() itself is. */
      var storageManager = nativeNavigator && nativeNavigator.storage;
      var nativePersisted = storageManager &&
        typeof storageManager.persisted === 'function'
        ? storageManager.persisted : null;
      function persistedState() {
        if (!nativePersisted) return promiseResolve('prompt');
        try {
          return promiseThen(callFn(nativePersisted, storageManager),
            function (persisted) {
              return persisted ? 'granted' : 'prompt';
            },
            function () { return 'prompt'; });
        } catch (err) {
          return promiseResolve('prompt');
        }
      }
      function permissionStateOf(feature, detail) {
        if (feature === 'battery' || feature === 'nfc' ||
            delegationDenies(feature)) {
          return promiseResolve('denied');
        }
        /* A feature whose request API this document does not have
         * or cannot complete answers denied, as its request does:
         * idle detection is not exposed in a frame, and the
         * passkey and federated ceremonies are refused above. */
        if (feature === 'idle-detection' && !hasIdleDetector) {
          return promiseResolve('denied');
        }
        if ((feature === 'publickey-credentials-get' ||
             feature === 'publickey-credentials-create' ||
             feature === 'identity-credentials-get') &&
            ceremonyUnavailable()) {
          return promiseResolve('denied');
        }
        var cleaned = cleanDetail(detail);
        if (cleaned === undefined) return promiseResolve('prompt');
        var how = permissionPolicy([feature], cleaned, null);
        if (how === 'auto') {
          if (feature === 'persistent-storage') {
            return persistedState();
          }
          if (feature === 'encrypted-media') {
            return shellPermissionState(feature, cleaned);
          }
          return promiseResolve('granted');
        }
        if (how === 'session' &&
            sessionGrants[sessionGrantKey([feature], cleaned)]) {
          return promiseResolve('granted');
        }
        return shellPermissionState(feature, cleaned);
      }
      /* One facade per query name and detail, as the native query
       * answers with one status per descriptor. The setter that
       * refreshes a standing facade's state is kept beside it here,
       * never on the facade a page is handed. */
      var facades = objectCreate(null);
      function wrapStatus(nativeStatus, name, feature, detail, state,
          variant) {
        var facadeKey = name + '\n' + sessionGrantKey([feature],
          cleanDetail(detail)) + '\n' + (variant || '');
        var existing = facades[facadeKey];
        if (existing) {
          existing.setState(state);
          return existing.facade;
        }
        var current = state;
        var facade = eventFacade(permissionStatusProto);
        objectDefineProperties(facade, {
          name: { value: name, enumerable: true },
          state: {
            get: function () { return current; },
            enumerable: true
          }
        });
        defineEventHandler(facade, 'onchange', 'change');
        /* The one way the state moves, whichever path learned of
         * it - a native change re-asked of the shell, or a fresh
         * query refreshing the standing facade: 'change' fires
         * exactly when the state actually changes, so a refresh
         * is not silent and a native change the shell's answer
         * does not move is not an empty event. Listeners and
         * onchange run in registration order, on the facade
         * itself, as natively. */
        /* A refresh answers asynchronously, and two standing
         * at once can answer out of order: only the latest
         * one's answer moves the state, and a state set
         * directly - a fresh query refreshing the facade -
         * stands over every refresh still waiting. */
        var generation = 0;
        function setState(next) {
          generation++;
          if (next === current) return;
          current = next;
          fireOnFacade(facade, 'change');
        }
        function refresh() {
          var mine = ++generation;
          promiseThen(permissionStateOf(feature, detail),
            function (next) {
              if (mine === generation) setState(next);
            });
        }
        try {
          nativeStatus.addEventListener('change', refresh);
        } catch (err) { /* no change events to forward */ }
        /* A shell decision for this feature in this document
         * refreshes the facade the same way (confirmPermission
         * above); the native status does not move for it. */
        pushItem(permissionStatusRefreshers, {
          feature: feature, refresh: refresh
        });
        facades[facadeKey] = {
          facade: facade,
          setState: setState
        };
        return facade;
      }
      function queryDescriptor(descriptor) {
        var snapshot = plainDictionary(descriptor,
          ['name', 'sysex', 'userVisibleOnly']);
        if (snapshot && typeof snapshot === 'object' &&
            'name' in snapshot) {
          snapshot.name = stringPosition(snapshot.name);
        }
        return snapshot;
      }
      function queryDetail(snapshot, feature) {
        /* The one query descriptor member that names a narrower
         * form of its feature, as the request itself carries it. */
        if (feature === 'midi' && snapshot &&
            typeof snapshot === 'object') {
          return { sysex: !!snapshot.sysex };
        }
        return null;
      }
      /* The descriptor member that names a distinct status
       * without naming a narrower grant: push's
       * userVisibleOnly. It stands in the facade's identity
       * alone, never in the detail the shell judges - the
       * shell's detail definition has no such key, and a
       * detail carrying it would be refused whole. Two
       * descriptors differing only there answer two facades,
       * as the native query answers two statuses. */
      function queryVariant(snapshot, name) {
        return name === 'push'
          ? 'userVisibleOnly=' +
            !!(snapshot && snapshot.userVisibleOnly)
          : '';
      }
      installWrapper(proto, 'query', function (descriptor) {
        if (!isInstance(this, NativePermissions)) {
          return promiseReject(new NativeTypeError('Illegal invocation'));
        }
        var snapshot;
        try {
          snapshot = queryDescriptor(descriptor);
        } catch (err) {
          return promiseReject(err);
        }
        var name = snapshot && typeof snapshot === 'object'
          ? snapshot.name : undefined;
        var feature = typeof name === 'string'
          ? FEATURE_OF_QUERY[name] : undefined;
        var self = this;
        var result;
        try {
          result = callFn(nativeQuery, self, snapshot);
        } catch (err) {
          if (!feature) return promiseReject(err);
          result = null;
        }
        if (!feature) return promiseResolve(result);
        var detail = queryDetail(snapshot, feature);
        /* A gated name the browser does not know as a query name
         * still answers with the shell's state, on a status of this
         * patch's own; a name outside the confirmed set keeps the
         * native answer, rejection included. */
        return promiseThen(promiseThen(promiseResolve(result), null,
          function (err) {
          /* Push without userVisibleOnly is a descriptor the
           * browser itself refuses where it does not support
           * it (Chromium rejects NotSupportedError): that
           * refusal stands, not a shell-state facade in its
           * place. Where the browser answers it, the facade
           * below stands under its own variant. */
          if (name === 'push' &&
              !(snapshot && snapshot.userVisibleOnly)) throw err;
          return new NativeEventTarget();
          }), function (status) {
          return promiseThen(permissionStateOf(feature, detail),
            function (state) {
            return wrapStatus(status || new NativeEventTarget(), name,
              feature, detail, state, queryVariant(snapshot, name));
          });
        });
      }, function (descriptor) {
        /* The wrapper could not be installed and this stub stands in
         * its place: gated features still answer with the shell's
         * state, anything else is denied the query rather than
         * answered natively. */
        if (!isInstance(this, NativePermissions)) {
          return promiseReject(new NativeTypeError('Illegal invocation'));
        }
        var snapshot;
        try {
          snapshot = queryDescriptor(descriptor);
        } catch (err) {
          return promiseReject(err);
        }
        var name = snapshot && typeof snapshot === 'object'
          ? snapshot.name : undefined;
        var feature = typeof name === 'string'
          ? FEATURE_OF_QUERY[name] : undefined;
        if (feature) {
          var detail = queryDetail(snapshot, feature);
          return promiseThen(permissionStateOf(feature, detail),
            function (state) {
            return wrapStatus(new NativeEventTarget(), name, feature,
              detail, state, queryVariant(snapshot, name));
          });
        }
        return promiseReject(new NativeTypeError(
          'The provided value is not a valid permission name.'));
      });
    });

    /*
     * Apple Pay: constructing a session shows nothing, so the native
     * session is constructed at once (its validation stays
     * synchronous) and begin() is the confirmed request, as
     * PaymentRequest.show is. The facade delegates the session's
     * events and completion methods to the native session held in
     * the closure. A denial fires the cancel event. The shell prompt
     * is asynchronous, so the transient activation Apple Pay expects
     * at begin() may have expired by the time it is allowed; the
     * native session then cancels, as it does for a stale gesture.
     */
    install(function () {
      var NativeApplePay = o.ApplePaySession;
      if (typeof NativeApplePay !== 'function') return;
      var HANDLERS = ['onvalidatemerchant', 'onpaymentmethodselected',
        'onshippingmethodselected', 'onshippingcontactselected',
        'onpaymentauthorized', 'oncancel'];
      function ApplePaySession(version, paymentRequest) {
        if (!(isInstanceOf(this, NativeApplePay))) {
          throw new NativeTypeError(
            "Failed to construct 'ApplePaySession': Please use the 'new' operator.");
        }
        var snapshot = snapshotArg(paymentRequest);
        var real = new NativeApplePay(version, snapshot);
        var facade = this;
        var handlers = objectCreate(null);
        var begun = false;
        var aborted = false;
        listForEach(HANDLERS, function (key) {
          objectDefineProperty(facade, key, {
            get: function () { return handlers[key] || null; },
            set: function (value) { handlers[key] = value; },
            enumerable: true
          });
          try {
            real[key] = function (ev) {
              var handler = handlers[key];
              if (typeof handler === 'function') callFn(handler, facade, ev);
            };
          } catch (err) { /* the native session keeps its own handler */ }
        });
        facade.begin = function () {
          if (begun) {
            throw deniedError('InvalidStateError',
              'The Apple Pay session has already begun.');
          }
          begun = true;
          confirmAll(['payment'], { applePay: true },
            function (allowed) {
              if (aborted) return;
              if (!allowed) {
                var handler = handlers.oncancel;
                if (typeof handler === 'function') {
                  try { callFn(handler, facade, new NativeEvent('cancel')); }
                  catch (err) { /* ignore */ }
                }
                return;
              }
              try { real.begin(); } catch (err) { /* the session cancels */ }
            });
        };
        facade.abort = function () {
          aborted = true;
          try { return real.abort(); } catch (err) { return undefined; }
        };
        listForEach(['completeMerchantValidation', 'completePaymentMethodSelection',
         'completeShippingMethodSelection', 'completeShippingContactSelection',
         'completePayment', 'completeCouponCodeChange'
        ], function (key) {
          facade[key] = function () {
            var args = snapshotArgs(callFn(arraySlice, arguments));
            return applyFn(real[key], real, args);
          };
        });
      }
      ApplePaySession.prototype = objectCreate(NativeApplePay.prototype);
      objectDefineProperty(ApplePaySession.prototype, 'constructor',
        { value: ApplePaySession, writable: true, configurable: true });
      /* Statics and status constants carry over as they are. */
      listForEach(objectGetOwnPropertyNames(NativeApplePay), function (key) {
        if (key === 'prototype' || key === 'length' || key === 'name') return;
        try {
          objectDefineProperty(ApplePaySession, key,
            objectGetOwnPropertyDescriptor(NativeApplePay, key));
        } catch (err) { /* ignore */ }
      });
      var installed = false;
      try {
        o.ApplePaySession = ApplePaySession;
        installed = o.ApplePaySession === ApplePaySession;
      } catch (err) { /* fall through to defineProperty */ }
      if (!installed) {
        try {
          objectDefineProperty(o, 'ApplePaySession', {
            value: ApplePaySession, writable: true, configurable: true
          });
        } catch (err) { /* neither writable nor configurable */ }
      }
    });

    /*
     * Notifications: requestPermission asks the shell first and only
     * then the browser, resolving 'denied' when either refuses. The
     * constructor is synchronous, so it returns a facade in this
     * realm that constructs the real notification once the shell (and
     * then the browser) allows it, and fires the error event when
     * refused; without that, a browser permission granted to this
     * origin for one site would let every site display notifications
     * without asking. Notification.permission reports 'default'
     * unless the browser has denied it outright, so a site that
     * checks it asks through requestPermission instead of assuming a
     * grant made for another site.
     */
    install(function () {
      var NativeNotification = o.Notification;
      if (typeof NativeNotification === 'function' &&
          typeof NativeNotification.requestPermission === 'function') {
        var nativeRequestPermission = NativeNotification.requestPermission;
        var browserNotificationPermission = function (callback) {
          var done = false;
          var finish = function (result) {
            if (done) return;
            done = true;
            callback(typeof result === 'string' ? result : 'denied');
          };
          try {
            var returned =
              callFn(nativeRequestPermission, NativeNotification, finish);
            if (returned && typeof returned === 'object') {
              promiseThen(returned, finish, function () {
                finish('denied');
              });
            }
          } catch (err) {
            finish('denied');
          }
        };
        function Notification(title, options) {
          if (!new.target) {
            throw new NativeTypeError(
              "Failed to construct 'Notification': Please use the 'new' operator.");
          }
          /* Title and options are snapshotted before the shell is
           * asked; the snapshot is what the native constructor
           * receives, so mutating the original while the prompt is
           * up cannot change the notification that was confirmed. */
          if (typeof title === 'symbol') {
            throw new NativeTypeError(
              'Failed to convert value to a string.');
          }
          var titleText = NativeString(title);
          var opts = options && typeof options === 'object'
            ? snapshotArg(options) : {};
          /* The string members are converted here, where the
           * snapshot stands, as the native constructor converts
           * them: a symbol, or a value whose conversion throws,
           * is a synchronous TypeError from the constructor, not
           * a facade that stands silent while the conversion
           * fails behind the shell prompt, uncatchable. The
           * image members then reach resolveNotificationOptions
           * already strings. */
          listForEach(['dir', 'lang', 'body', 'tag', 'icon',
           'badge', 'image'], function (key) {
            if (opts[key] != null) {
              opts[key] = notificationStringText(opts[key]);
            }
          });
          if (arrayIsArray(opts.actions)) {
            listForEach(opts.actions, function (action) {
              if (!action || typeof action !== 'object') return;
              listForEach(['action', 'title', 'icon'],
                function (key) {
                  if (action[key] != null) {
                    action[key] = notificationStringText(action[key]);
                  }
                });
            });
          }
          /* The facade returned below is itself an EventTarget
           * wearing this constructor's prototype, so its events
           * name it as target, currentTarget and this, and its
           * on* handlers run in registration order with its
           * listeners, as natively. */
          /* A subclass instance stands on the subclass
           * prototype, as a browser's does; the facade's
           * intermediate carries the handlers either way. */
          var facade = eventFacade(
            new.target !== Notification &&
            new.target.prototype &&
            (typeof new.target.prototype === 'object' ||
             typeof new.target.prototype === 'function')
              ? new.target.prototype : Notification.prototype);
          var real = null;
          var closed = false;
          /* Own data properties, as the native attributes are
           * getter-only on the prototype: assigning through them
           * throws in strict mode. Non-configurable, as every
           * facade field and method here stands: deleting one
           * would uncover the prototype's brand-checking getter
           * or method, and the read after it would throw
           * Illegal invocation where a native instance reads
           * its field. */
          var fields = {
            title: titleText,
            dir: opts.dir || 'auto',
            lang: opts.lang || '',
            body: opts.body || '',
            tag: opts.tag || '',
            icon: opts.icon || '',
            badge: opts.badge || '',
            image: opts.image || '',
            data: opts.data === undefined ? null : opts.data,
            renotify: !!opts.renotify,
            requireInteraction: !!opts.requireInteraction,
            silent: opts.silent === undefined ? null : !!opts.silent,
            vibrate: arrayIsArray(opts.vibrate) ? sliceOf(opts.vibrate) : [],
            timestamp: dateNow(),
            actions: []
          };
          var descriptors = {};
          listForEach(objectKeys(fields), function (key) {
            descriptors[key] = {
              value: fields[key], enumerable: true
            };
          });
          objectDefineProperties(facade, descriptors);
          var fire = function (type) { fireOnFacade(facade, type); };
          listForEach(['click', 'show', 'error', 'close'], function (type) {
            defineEventHandler(facade, 'on' + type, type);
          });
          /* close is the facade's own: the native one brand-checks
           * against Notification's internal slots, which the
           * facade does not carry. addEventListener and kin are
           * EventTarget's own, inherited as natively. */
          objectDefineProperties(facade, {
            close: {
              value: function () {
                closed = true;
                if (real) {
                  try { real.close(); } catch (err) { /* ignore */ }
                }
              }
            }
          });
          confirmAll(['notifications'], function (allowed) {
            if (closed) return;
            if (!allowed) {
              fire('error');
              return;
            }
            browserNotificationPermission(function (result) {
              if (closed) return;
              if (result !== 'granted') {
                fire('error');
                return;
              }
              /* The image addresses are fetched through the proxy
               * and handed over as data: form (browserImageUrl),
               * after the allow, so a refused notification fetches
               * nothing. */
              promiseThen(resolveNotificationOptions(opts),
                function (resolved) {
                  if (closed) return;
                  try {
                    real = new NativeNotification(titleText, resolved);
                  } catch (err) {
                    fire('error');
                    return;
                  }
                  listForEach(['show', 'error', 'close', 'click'], function (type) {
                      try {
                        real.addEventListener(type, function () {
                          fire(type);
                        });
                      } catch (err) { /* ignore */ }
                    });
                });
            });
          });
          return facade;
        }
        Notification.prototype = objectCreate(NativeNotification.prototype);
        notificationFacadeProto = Notification.prototype;
        objectDefineProperty(Notification.prototype, 'constructor',
          { value: Notification, writable: true, configurable: true });
        objectDefineProperty(Notification, 'permission', {
          get: function () {
            try {
              return NativeNotification.permission === 'denied' ? 'denied' : 'default';
            } catch (err) {
              return 'denied';
            }
          },
          enumerable: true,
          configurable: true
        });
        Notification.maxActions = NativeNotification.maxActions || 0;
        try {
          objectDefineProperty(Notification, 'length',
            { value: NativeNotification.length, configurable: true });
        } catch (err) { /* the shape is cosmetic */ }
        Notification.requestPermission = function (callback) {
          return new NativePromise(function (resolve) {
            confirmAll(['notifications'], function (allowed) {
              if (!allowed) {
                if (typeof callback === 'function') {
                  callFn(nativeSetTimeout, o, function () {
                    callback('denied');
                  }, 0);
                }
                resolve('denied');
                return;
              }
              browserNotificationPermission(function (result) {
                if (typeof callback === 'function') callback(result);
                resolve(result);
              });
            });
          });
        };
        var installedNotification = false;
        try {
          o.Notification = Notification;
          installedNotification = o.Notification === Notification;
        } catch (err) { /* fall through to defineProperty */ }
        if (!installedNotification) {
          try {
            objectDefineProperty(o, 'Notification', {
              value: Notification, writable: true, configurable: true
            });
          } catch (err) { /* neither writable nor configurable */ }
        }
      }
    });


    /*
     * A site's own service worker cannot register: the proxy's
     * worker owns this origin's scope, and the vendor deletes
     * navigator.serviceWorker so a registration cannot claim it.
     * Deleted outright, though, the property is undefined and the
     * usual feature test ('serviceWorker' in navigator, then
     * .register) throws instead of failing as a registration
     * failure. The facade keeps the shape - no controller, a
     * register() that rejects, no registrations - without giving
     * the site a worker, offline support or push.
     *
     * The facade stands in every document the patch runs in,
     * not only where the vendor deleted the property: an
     * about:blank child keeps the real container (the vendor's
     * deletion lands on the realm that loaded it, not the
     * child's), and that container is a cookie-sync recipient
     * in Firefox, where the child stands as a controlled
     * client - a listener the site puts on it would hear every
     * cookie the sync carries, HttpOnly values and real
     * addresses included. The prototype accessor is replaced
     * with the facade as well, so reading the descriptor off
     * Navigator.prototype and calling its getter answers the
     * facade, not the real container the own property shadows.
     * The inject script's cookie-sync listener stands on the
     * real container it registered on before the patch ran, so
     * replacing what the page can read does not move it; the
     * worker likewise sends the sync only to the documents
     * whose jar it updates (sw.js), an about:blank child not
     * among them - its jar stands as the copy taken when its
     * frame was hooked, and the sync never updated it.
     */
    install(function () {
      if (!nativeNavigator) return;
      var container = eventFacade(
        o.ServiceWorkerContainer && o.ServiceWorkerContainer.prototype);
      var rejectRegister = function () {
        return promiseReject(new NativeTypeError(
          "Failed to register a ServiceWorker: the site's service " +
          'worker cannot run under the proxy origin.'));
      };
      objectDefineProperties(container, {
        controller: { value: null, enumerable: true },
        ready: {
          value: new NativePromise(function () { /* never settles */ }),
          enumerable: true
        },
        register: { value: rejectRegister, writable: true },
        getRegistration: {
          value: function () { return promiseResolve(undefined); },
          writable: true
        },
        getRegistrations: {
          value: function () { return promiseResolve([]); },
          writable: true
        },
        startMessages: {
          value: function () { /* no worker to start */ },
          writable: true
        }
      });
      listForEach(['controllerchange', 'message', 'messageerror'], function (type) {
        defineEventHandler(container, 'on' + type, type);
      });
      try {
        objectDefineProperty(nativeNavigator, 'serviceWorker', {
          value: container, enumerable: true, configurable: true
        });
      } catch (err) { /* the property stays absent */ }
      try {
        if (o.Navigator && o.Navigator.prototype) {
          objectDefineProperty(o.Navigator.prototype, 'serviceWorker', {
            get: function () { return container; },
            enumerable: true, configurable: true
          });
        }
      } catch (err) { /* the own property above still stands */ }
    });

    /* ---- beforeunload ---------------------------------------------------- */
    /*
     * Closing the tab removes the iframe; the page's beforeunload
     * handler never runs, so a page holding unsaved work closes
     * without the warning a browser shows. The patch reports whether
     * the tab's top document has a handler, and the shell asks before
     * closing. Presence is all that is reported: whether the handler
     * would actually warn cannot be known without running it, so a
     * page that always registers one is asked about even when it
     * would have let the tab close. A handler in a nested frame is
     * not reported. The handlers themselves stand registered
     * natively - an addEventListener handler through its wrapper,
     * the onbeforeunload handler through the native accessor the
     * locked property delegates to - so a navigation or reload
     * inside the page prompts as a browser's does, once; the
     * shell's question stands only for the close, where removing
     * the iframe runs no native prompt, so the two never stack.
     *
     * The report is kept matching the registrations the browser
     * holds, in the browser's own identity: a registration is a
     * (listener, capture) pair, so a bubble removal does not drop
     * a capture handler, a once handler leaves the report as it
     * fires, and a signal handler leaves it on abort (an
     * already-aborted signal registers nothing and reports
     * nothing). The options are read once, in the native
     * conversion's order, and the snapshot is what the native
     * call receives, so a getter answering differently on a
     * second read cannot split the report from the registration.
     * Each handler is registered through a wrapper of its own -
     * the one place listener identity does not stand as
     * written. A registration standing under the page's own
     * identity cannot be removed reliably once a removal naming
     * the other capture, or a removal of the same listener's
     * other-capture registration, has passed through the
     * rewriting layer: the matching removal after it leaves the
     * handler standing while the report drops it. Per-entry
     * wrappers keep each registration's removal identity apart;
     * removal by the page's own listener identity is mapped to
     * the entry's wrapper, a once entry drops from the report
     * as its wrapper fires, and this, the event and the
     * registration order stand as natively.
     *
     * The tracking stands where a page cannot drop it by
     * deleting or redefining the window's own properties: the
     * wrapper is installed on EventTarget.prototype, judging
     * only this window's beforeunload registrations and passing
     * every other call through untouched, and the same wrapper
     * stands on the window as a locked own property
     * (non-writable, non-configurable, enumerable), as
     * onbeforeunload stands locked (non-configurable,
     * enumerable, as the native own accessor stands but for
     * the configurability). The price is that a page
     * monkey-patching window.addEventListener /
     * removeEventListener, or deleting or redefining those or
     * onbeforeunload, finds the assignment refused (a throw in
     * strict code) where a browser tab lets it shadow the
     * native methods; the prototype methods keep their native
     * writable, configurable shape, so a page replacing
     * EventTarget.prototype.addEventListener itself, or calling
     * another realm's prototype method on this window, still
     * registers outside the report.
     */
    install(function () {
      if (!shell || typeof shell.noteBeforeUnload !== 'function') return;
      if (tabTop !== o) return;
      var handlers = []; // { listener, capture, registered }
      var attrHandler = false;
      /* The native onbeforeunload accessor, captured before the
       * locked property below stands over it: the handler the
       * document was parsed with (a body attribute) is read
       * through it, a handler set through the property is
       * registered through it, and a body attribute set or
       * removed after load moves the same native handler, so
       * the property reads back what the browser holds. */
      var nativeOnBeforeUnload = null;
      try {
        var holder = o;
        while (holder && !nativeOnBeforeUnload) {
          var desc = objectGetOwnPropertyDescriptor(
            holder, 'onbeforeunload');
          if (desc && typeof desc.get === 'function' &&
              typeof desc.set === 'function') {
            nativeOnBeforeUnload = desc;
          }
          holder = objectGetPrototypeOf(holder);
        }
      } catch (err) { /* the patch value below stands */ }
      function report() {
        try {
          /* A document sandboxed without allow-modals shows no
           * beforeunload dialog in a browser, so its handler is
           * not reported and the shell does not ask either. */
          callShell('noteBeforeUnload', [{
            opener: o, present: sandboxAllows('allow-modals') &&
              (handlers.length > 0 || attrHandler ||
              typeof o.onbeforeunload === 'function')
          }]);
        } catch (err) { /* the shell is gone */ }
      }
      function findHandler(listener, capture) {
        for (var i = 0; i < handlers.length; i++) {
          if (handlers[i].listener === listener &&
              handlers[i].capture === capture) return handlers[i];
        }
        return null;
      }
      function dropHandler(entry) {
        var at = indexOfOf(handlers, entry);
        if (at !== -1) listSplice(handlers, at, 1);
        /* The abort listener stands only while the entry
         * does: a handler removed by hand, or a once handler
         * that fired, leaves nothing on the signal for an
         * abort that may never come. */
        if (entry.detachAbort) {
          var detach = entry.detachAbort;
          entry.detachAbort = null;
          detach();
        }
      }
      function isListener(listener) {
        return typeof listener === 'function' ||
          (typeof listener === 'object' && listener !== null);
      }
      /* The type as the native DOMString conversion reads it,
       * read once: a symbol stands as itself, so the native
       * call refuses it in its own words. */
      function typeName(type) {
        return typeof type === 'symbol' ? type : NativeString(type);
      }
      /* The options as the native dictionary conversion reads
       * them - capture, once, passive, signal, in that order;
       * a removal reads capture alone. A signal left undefined
       * stands absent from the snapshot, as natively; a null
       * one stands in it, for the native call to refuse. */
      function snapshotOptions(options, remove) {
        if (typeof options === 'boolean') return { capture: options };
        if (options === null || options === undefined) return {};
        var snapshot = { capture: !!options.capture };
        if (!remove) {
          snapshot.once = !!options.once;
          snapshot.passive = !!options.passive;
          var signal = options.signal;
          if (signal !== undefined) snapshot.signal = signal;
        }
        return snapshot;
      }
      var nativeAdd = nativeAddEventListener;
      var nativeRemove = o.removeEventListener;
      function addEventListener(type, listener, options) {
        if (this !== o) {
          return callFn(nativeAddEventListener, this, type, listener, options);
        }
        var name = typeName(type);
        if (name !== 'beforeunload' ||
            (listener !== null && listener !== undefined &&
             !isListener(listener))) {
          /* Not this report's registration, or a listener the
           * native conversion refuses before it reads the
           * options: the native call judges it as written. */
          return callFn(nativeAdd, o, name, listener, options);
        }
        var snapshot = snapshotOptions(options, false);
        var capture = !!snapshot.capture;
        var entry = isListener(listener)
          ? findHandler(listener, capture) : null;
        if (entry) {
          /* The registration already stands: a duplicate add
           * registers nothing a second time, as natively - the
           * wrapper standing in the browser would otherwise be
           * registered again and fire twice. A signal naming
           * no AbortSignal is still refused as the native
           * conversion refuses it. */
          if (snapshot.signal !== undefined &&
              o.AbortSignal && o.AbortSignal.prototype) {
            var abortedDesc = objectGetOwnPropertyDescriptor(
              o.AbortSignal.prototype, 'aborted');
            if (abortedDesc && abortedDesc.get) {
              callFn(abortedDesc.get, snapshot.signal);
            }
          }
          return undefined;
        }
        var fresh = null;
        var registered = listener;
        if (isListener(listener)) {
          fresh = {
            listener: listener, capture: capture,
            registered: null
          };
          registered = function (ev) {
            if (snapshot.once) dropHandler(fresh);
            try {
              if (typeof listener === 'function') {
                callFn(listener, this, ev);
              } else {
                listener.handleEvent(ev);
              }
            } finally {
              if (snapshot.once) report();
            }
          };
          fresh.registered = registered;
        }
        callFn(nativeAdd, o, name, registered, snapshot);
        if (!isListener(listener)) return undefined;
        if (snapshot.signal) {
          /* Through the native getter, as the duplicate
           * registration above validates it: an own aborted
           * the page stands on the signal could answer true
           * for a signal that never aborted - the handler
           * then registered natively and never reported -
           * or run page code inside the registration. */
          var signalDesc = o.AbortSignal && o.AbortSignal.prototype
            ? objectGetOwnPropertyDescriptor(
                o.AbortSignal.prototype, 'aborted')
            : null;
          var aborted = signalDesc && signalDesc.get
            ? callFn(signalDesc.get, snapshot.signal)
            : snapshot.signal.aborted;
          if (aborted) return undefined;
        }
        pushItem(handlers, fresh);
        if (snapshot.signal) {
          var signal = snapshot.signal;
          var onAbort = function () {
            if (indexOfOf(handlers, fresh) !== -1) {
              dropHandler(fresh);
              report();
            }
          };
          fresh.detachAbort = function () {
            try {
              callFn(nativeRemoveEventListener, signal, 'abort', onAbort);
            } catch (err) { /* the signal stands as it was */ }
          };
          try {
            callFn(nativeAddEventListener, signal, 'abort', onAbort, { once: true });
          } catch (err) {
            try {
              signal.addEventListener(
                'abort', onAbort, { once: true });
            } catch (err2) { /* the entry stands until removed */ }
          }
        }
        report();
        return undefined;
      }
      function removeEventListener(type, listener, options) {
        if (this !== o) {
          return callFn(nativeRemoveEventListener, this, type, listener, options);
        }
        var name = typeName(type);
        if (name !== 'beforeunload' ||
            (listener !== null && listener !== undefined &&
             !isListener(listener))) {
          return callFn(nativeRemove, o, name, listener, options);
        }
        var snapshot = snapshotOptions(options, true);
        var entry = isListener(listener)
          ? findHandler(listener, !!snapshot.capture) : null;
        callFn(nativeRemove, o, name, entry ? entry.registered : listener, snapshot);
        if (entry) {
          dropHandler(entry);
          report();
        }
        return undefined;
      }
      installWrapper(
        o.EventTarget.prototype, 'addEventListener', addEventListener);
      installWrapper(o.EventTarget.prototype, 'removeEventListener',
        removeEventListener);
      try {
        objectDefineProperty(o, 'addEventListener', {
          value: addEventListener, writable: false,
          configurable: false, enumerable: true
        });
      } catch (err) { /* the prototype wrapper still stands */ }
      try {
        objectDefineProperty(o, 'removeEventListener', {
          value: removeEventListener, writable: false,
          configurable: false, enumerable: true
        });
      } catch (err) { /* the prototype wrapper still stands */ }
      var onbeforeunloadValue = null;
      try {
        objectDefineProperty(o, 'onbeforeunload', {
          configurable: false,
          enumerable: true,
          get: function () {
            return nativeOnBeforeUnload
              ? callFn(nativeOnBeforeUnload.get, o)
              : onbeforeunloadValue;
          },
          set: function (value) {
            var handler =
              typeof value === 'function' ? value : null;
            if (nativeOnBeforeUnload) {
              callFn(nativeOnBeforeUnload.set, o, handler);
            } else {
              onbeforeunloadValue = handler;
            }
            report();
          }
        });
      } catch (err) { /* the native property stands */ }
      /* A handler the document was parsed with (body onbeforeunload)
       * is already on the window when the patch runs; the body may
       * not be parsed yet at that point, so the attribute is read
       * again as parsing finishes, and watched thereafter: a body
       * onbeforeunload set or removed after load is a handler gained
       * or lost just as an addEventListener one is. */
      try {
        if (typeof o.onbeforeunload === 'function') report();
      } catch (err) { /* ignore */ }
      var checkAttr = function () {
        try {
          if (nativeOnBeforeUnload) {
            /* The attribute moved the native handler itself;
             * the report reads it through the property. */
            report();
            return;
          }
          var body = documentBodyOf() || documentElementOf();
          var present = !!(body && callFn(hasAttr, body, 'onbeforeunload'));
          if (present !== attrHandler) {
            attrHandler = present;
            report();
          }
        } catch (err) { /* ignore */ }
      };
      callFn(nativeSetTimeout, o, checkAttr, 0);
      try {
        callFn(nativeAddEventListener, patchDocument, 'DOMContentLoaded', checkAttr);
        callFn(nativeAdd, o, 'load', checkAttr);
        var attrObserver = new NativeMutationObserver(checkAttr);
        attrObserver.observe(patchDocument, {
          attributes: true, subtree: true,
          attributeFilter: ['onbeforeunload']
        });
      } catch (err) { /* the timed check stands */ }
    });

    /* ---- embed and object ------------------------------------------------ */
    /*
     * An <embed> / <object> load does not fire the service
     * worker's fetch event in Chromium (the plugin load, the PDF
     * viewer included, bypasses it as a download request does),
     * so the rewritten address reaches the server as a plain
     * request for a proxied path and 404s, and the target is
     * never asked. The vendor attribute table therefore takes
     * embed src / object data off the element, the original
     * standing only as its encoded stash, and the load is made
     * here instead: the resource is fetched through the proxy
     * (the page's own fetch, as a download's is) and handed to
     * the element as a blob address, which the viewer can also
     * save from - a proxied address it could not. The price is
     * the whole resource in memory before it shows, with no
     * range streaming while it arrives.
     *
     * A scriptable document (HTML, XHTML, SVG, XML) is never
     * handed over as a blob: that would be an unpatched document
     * on the proxy origin. It stands in an iframe on the proxied
     * address instead, patched as any framed page is, with the
     * element's carried attributes (below) on it. Where the type is
     * known before the fetch (the type attribute), no fetch is
     * spent learning it; where only the response says, the
     * iframe fetches the document again.
     *
     * A blob: / data: scriptable document is refused the same
     * way a blob: / data: tab is: nothing loads, and the element
     * is told so with an error event. A sandboxed frame without
     * allow-downloads gets the PDF in an iframe on the proxied
     * address, so the viewer's save stays refused as the sandbox
     * asks instead of saving from the blob.
     */
    install(function embedObject() {
      var handled = new NativeWeakMap(); // element -> { url, objectUrl }
      function scriptable(essence) {
        return essence === 'text/html' ||
          essence === 'application/xhtml+xml' ||
          essence === 'image/svg+xml' || essence === 'text/xml' ||
          essence === 'application/xml' || regexpTest(/\+xml$/, essence);
      }
      function essenceOf(value) {
        return stringToLowerCase(stringTrim(stringSplit(NativeString(value || ''), ';')[0]));
      }
      /* The native form of an object address this document
       * creates: the vendor createObjectURL hands the page a
       * blob: address naming the real origin, the same pathname
       * on the proxy origin being the address the browser holds
       * (the vendor patch in scramjet.js; vendor/scramjet/UPSTREAM.md). */
      function nativeObjectUrl(blob) {
        var created = callFn(nativeCreateObjectURL, NativeURL, blob);
        return nativeBlobAddress(created) || created;
      }
      /* Only the attributes that keep their meaning on an iframe
       * and carry no destination or delegation of their own are
       * carried over. Anything else the element stands with -
       * srcdoc (a document the browser would load as written,
       * real addresses inside it included), sandbox, csp,
       * credentialless, nonce, integrity, an event handler, a
       * data-* value - stays behind: copying by exclusion let
       * every attribute nobody had named yet through, srcdoc
       * first. allow / allowfullscreen stay behind too: an
       * embed / object delegates nothing, so carrying them would
       * invent a permissions delegation (autoplay, fullscreen
       * and the rest of the unprompted features) the element
       * never had; the prompted features stay prompted either
       * way. referrerpolicy, loading and fetchpriority keep the
       * load meaning they had on the element. */
      var IFRAME_CARRIED_ATTRS = [
        'id', 'class', 'style', 'title', 'name', 'width', 'height',
        'referrerpolicy', 'loading', 'fetchpriority'
      ];
      function replaceWithIframe(el, url) {
        var iframe = createElement('iframe');
        listForEach(IFRAME_CARRIED_ATTRS, function (name) {
          var value = nativeGetAttr ? nativeGetAttr(el, name) : null;
          if (value != null && nativeSetAttr) {
            nativeSetAttr(iframe, name, value);
          }
        });
        if (nativeSetAttr) {
          /* The original beside the proxied form, as the
           * rewriting stashes its own: without it the page
           * reading this iframe's src attribute back got the
           * app origin and the proxied path plain. */
          nativeSetAttr(iframe, 'scramjet-attr-src', stashEncode(url));
          nativeSetAttr(iframe, 'src', proxiedTarget(url, null, true));
        } else {
          callFn(setAttr, iframe, 'src', proxiedTarget(url, null, true));
        }
        var parent = callFn(nativeParentNode, el);
        if (parent) {
          parent.insertBefore(iframe, el);
          removeNode(el);
        }
      }
      function fail(el) {
        try {
          callFn(nativeDispatchEvent, el, new NativeEvent('error'));
        } catch (err) { /* ignore */ }
      }
      /* The blob address an element stands on is this patch's
       * own, minted for that element's load: when the element
       * leaves the document, or its address is taken off it,
       * the blob is revoked and the entry dropped, so the
       * resource does not stand in memory for the document's
       * life past the element that showed it, and a later
       * reinsertion loads afresh instead of standing on a
       * revoked address. A fetch still in flight for the
       * dropped entry lands nowhere (handled no longer names
       * it). */
      function releaseEntry(el) {
        var entry = stateGet(handled, el);
        if (!entry) return;
        stateDelete(handled, el);
        if (entry.objectUrl) {
          try { callFn(nativeRevokeObjectURL, NativeURL, entry.objectUrl); }
          catch (err) { /* ignore */ }
        }
      }
      function load(el) {
        if (!isConnectedOf(el)) return;
        var attr = localNameOf(el) === 'embed' ? 'src' : 'data';
        var raw = callFn(getAttr, el, attr);
        if (!raw) {
          releaseEntry(el);
          return;
        }
        var scheme = schemeOf(raw);
        var url = scheme === 'http:' || scheme === 'https:'
          ? toAbsolute(raw)
          : scheme === 'blob:' || scheme === 'data:' ? raw : null;
        if (!url) {
          releaseEntry(el);
          return;
        }
        var prev = stateGet(handled, el);
        if (prev && prev.url === url) return;
        var entry = { url: url, objectUrl: prev && prev.objectUrl };
        stateSet(handled, el, entry);
        var essence = essenceOf(callFn(getAttr, el, 'type'));
        var isHttp = scheme === 'http:' || scheme === 'https:';
        var pdf = essence === 'application/pdf' ||
          (isHttp && regexpTest(/\.pdf$/i, new NativeURL(url).pathname));
        if (isHttp && scriptable(essence)) {
          replaceWithIframe(el, url);
          return;
        }
        if (isHttp && pdf && !sandboxAllows('allow-downloads')) {
          replaceWithIframe(el, url);
          return;
        }
        if (!isHttp && scriptable(essence)) {
          fail(el);
          return;
        }
        var fetched;
        try {
          fetched = scheme === 'data:'
            ? promiseResolve({
                ok: true,
                headers: { get: function () { return null; } },
                blob: function () {
                  return promiseResolve(dataUrlBlob(url));
                }
              })
            : internalFetch(url, { credentials: 'include' });
        } catch (err) {
          fail(el);
          return;
        }
        promiseThen(promiseThen(promiseResolve(fetched),
          function (response) {
          if (!response || !response.ok) throw new NativeError('load failed');
          var responseEssence = essenceOf(
            stateGet(response.headers, 'content-type'));
          return promiseThen(response.blob(), function (blob) {
            if (!isConnectedOf(el) || stateGet(handled, el) !== entry) return;
            var blobEssence = essenceOf(blob.type) || responseEssence;
            if (scriptable(blobEssence) || scriptable(responseEssence)) {
              if (isHttp) replaceWithIframe(el, url);
              else fail(el);
              return;
            }
            var objectUrl = nativeObjectUrl(blob);
            if (entry.objectUrl) {
              try { callFn(nativeRevokeObjectURL, NativeURL, entry.objectUrl); }
              catch (err) { /* ignore */ }
            }
            entry.objectUrl = objectUrl;
            if (!essence && blobEssence && nativeSetAttr) {
              nativeSetAttr(el, 'type', blobEssence);
            }
            if (nativeSetAttr) nativeSetAttr(el, attr, objectUrl);
            else callFn(setAttr, el, attr, objectUrl);
          });
          }), null, function () {
          if (stateGet(handled, el) === entry) fail(el);
        });
      }
      /* An embed / object in an open shadow tree stands
       * outside the document observer's sight, so the scan
       * enters open roots it finds - a declarative tree in
       * inserted markup included - and each root found is
       * handed to the shadow watchers (noteShadowRoot), as a
       * root the page creates through attachShadow, open or
       * closed, is, and watched with the same observer. A
       * declarative closed tree cannot
       * be entered or watched and its embed / object does
       * not load: the address stands taken off the element,
       * so nothing loads directly either. The same scan
       * takes a permission element off wherever it stands
       * (PERMISSION_ELEMENTS above): one built by script
       * and put in the document or a shadow tree is removed
       * as the observer reports it, before a click can land
       * on it or an autolocate request can answer. */
      var observer = null;
      var watchedRoots = new NativeWeakSet();
      function watchRoot(root) {
        if (!root) return;
        if (observer && !stateHas(watchedRoots, root)) {
          stateAdd(watchedRoots, root);
          try {
            observer.observe(root, {
              childList: true, subtree: true, attributes: true,
              attributeFilter: ['src', 'data', 'type',
                'scramjet-attr-src', 'scramjet-attr-data']
            });
          } catch (err) { /* the scan below stands */ }
        }
        var kids = childNodesOf(root);
        if (kids) scanEach(kids);
      }
      /* One element's failure does not skip the elements after
       * it in the same scan: the first failure is rethrown once
       * the scan stands processed, as the record batch below
       * does. An embed whose load failed stands with its
       * address taken off by the vendor table, loading nothing
       * directly; what the isolation saves is every element
       * after it. */
      function scanEach(nodes) {
        var failure = null;
        for (var i = 0; i < nodes.length; i++) {
          try { scanNode(nodes[i]); }
          catch (err) { if (!failure) failure = err; }
        }
        if (failure) throw failure;
      }
      function scanOne(node) {
        if (isPermissionElement(node)) {
          removeNode(node);
          return true;
        }
        if (localNameOf(node) === 'embed' ||
            localNameOf(node) === 'object') {
          load(node);
        }
        var nodeShadow = getShadowRoot(node);
        if (nodeShadow) noteShadowRoot(nodeShadow);
        return false;
      }
      function scanNode(node) {
        if (!node || nodeTypeOf(node) !== 1) return;
        var failure = null;
        var removed = false;
        try { removed = scanOne(node); }
        catch (err) { failure = err; }
        if (!removed && firstElementChildOf(node)) {
          /* One scan for every element: an embed / object is
           * loaded, a permission element is taken off and an
           * open shadow host is entered, as the meta scrub
           * above walks an inserted subtree. */
          var els = queryAll(node, '*');
          for (var i = 0; i < els.length; i++) {
            try { scanOne(els[i]); }
            catch (err) { if (!failure) failure = err; }
          }
        }
        if (failure) throw failure;
      }
      /* Every embed / object in a removed subtree, open
       * shadow trees included, releases its blob (above). */
      function releaseNode(node) {
        var stack = [node];
        var failure = null;
        while (stack.length) {
          var current = listPop(stack);
          try {
            var type = nodeTypeOf(current);
            if (!current || (type !== 1 && type !== 11)) continue;
            if (localNameOf(current) === 'embed' ||
                localNameOf(current) === 'object') {
              releaseEntry(current);
            }
            var shadow = type === 1 ? getShadowRoot(current) : null;
            if (shadow) pushItem(stack, shadow);
            var kids = childNodesOf(current);
            if (kids) {
              for (var i = 0; i < kids.length; i++) pushItem(stack, kids[i]);
            }
          } catch (err) {
            if (!failure) failure = err;
          }
        }
        if (failure) throw failure;
      }
      function scanDocument() {
        try {
          var scanRoot = documentElementOf();
          if (scanRoot) scanNode(scanRoot);
        } catch (err) { /* ignore */ }
      }
      try {
        observer = new NativeMutationObserver(function (records) {
          /* As the meta refresh observer: one record's failure
           * does not skip the rest of the batch, and the first
           * failure is rethrown once it stands processed. */
          var failure = null;
          listForEach(records, function (record) {
            try {
              if (record.type === 'attributes') {
                scanNode(record.target);
              } else {
                for (var i = 0; i < record.removedNodes.length; i++) {
                  releaseNode(record.removedNodes[i]);
                }
                for (var j = 0; j < record.addedNodes.length; j++) {
                  scanNode(record.addedNodes[j]);
                }
              }
            } catch (err) {
              if (!failure) failure = err;
            }
          });
          if (failure) throw failure;
        });
        observer.observe(patchDocument, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ['src', 'data', 'type',
            'scramjet-attr-src', 'scramjet-attr-data']
        });
      } catch (err) { /* the scan below stands */ }
      pushItem(shadowWatchers, watchRoot);
      scanDocument();
      if (documentReadyState() === 'loading') {
        callFn(nativeAddEventListener, patchDocument, 'DOMContentLoaded', scanDocument);
      }
    });

    /* ---- drag, copy and cut ---------------------------------------------- */
    /*
     * A native link drag and a selection copy or cut are built by
     * the browser from the document as it stands: the rewritten href, $io query
     * and all, and the scramjet-attr-* originals beside it. Left
     * alone, dragging or copying a link out of the tab hands the
     * proxied address - with the real origin plain in its query - to
     * whatever receives it. These handlers run after the page's own
     * (bubble phase on the window): a page that prevented the default
     * or set its own drag / clipboard data keeps it, and only the
     * browser's own data has its proxied addresses put back to the
     * real ones the page itself sees. The context menu's copy link
     * address is the browser's and cannot be reached from here.
     */
    /* keepComma is for a whole attribute value, where a comma
     * can be fragment text of the one address standing there; in
     * running text and in a srcset candidate a comma is the
     * separator after the address, and eating it would join the
     * address to what follows (a srcset's next candidate, say). */
    function realUrlInText(text, keepComma) {
      if (typeof text !== 'string' || indexOfOf(text, '/sj/') === -1) {
        return text;
      }
      return stringReplace(text, keepComma
        ? /(?:https?:\/\/[^\s"'<>]+?)?\/sj\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/(~[^\s"'<>]*)/g
        : /(?:https?:\/\/[^\s"'<>,]+?)?\/sj\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/(~[^\s"'<>,]*)/g,
        function (whole, encoded) {
          try {
            var hashAt = indexOfOf(encoded, '#');
            var hash = hashAt === -1 ? '' : sliceOf(encoded, hashAt);
            var beforeHash = hashAt === -1 ? encoded : sliceOf(encoded, 0, hashAt);
            var queryAt = indexOfOf(beforeHash, '?');
            var segment = queryAt === -1 ? beforeHash : sliceOf(beforeHash, 0, queryAt);
            var kept = [];
            if (queryAt !== -1) {
              listForEach(stringSplit(sliceOf(beforeHash, queryAt + 1), '&'), function (pair) {
                var key = stringSplit(pair, '=')[0];
                try { key = nativeDecodeURIComponent(key); } catch (err) { /* keep */ }
                if (stringCharAt(key, 0) !== '$') pushItem(kept, pair);
              });
            }
            var real = codecDecode(segment);
            if (kept.length) {
              real += (indexOfOf(real, '?') === -1 ? '?' : '&') + listJoin(kept, '&');
            }
            return real + (hash ? '#' + decodeFragment(sliceOf(hash, 1)) : '');
          } catch (err) {
            return whole;
          }
        });
    }
    /* The candidates of a srcset value, read as the browser
     * reads them: an address up to the next space, a trailing
     * comma on it meaning no descriptor, else descriptors
     * (1x, 480w) up to the comma. The one reader for putting
     * real addresses back, judging pasted candidates and
     * putting pasted ones in proxied form. */
    function srcsetCandidates(value) {
      var out = [];
      var i = 0;
      while (i < value.length) {
        while (i < value.length && regexpTest(/[\s,]/, value[i])) i++;
        if (i >= value.length) break;
        var start = i;
        while (i < value.length && !regexpTest(/\s/, value[i])) i++;
        var url = sliceOf(value, start, i);
        var descriptor = '';
        if (stringCharAt(url, url.length - 1) === ',') {
          url = stringReplace(url, /,+$/, '');
        } else {
          var dStart = i;
          while (i < value.length && value[i] !== ',') i++;
          descriptor = stringTrim(sliceOf(value, dStart, i));
          if (i < value.length) i++;
        }
        if (url) pushItem(out, { url: url, descriptor: descriptor });
      }
      return out;
    }
    function srcsetJoined(candidates) {
      return listJoin(listMap(candidates, function (candidate) {
        return candidate.url +
          (candidate.descriptor ? ' ' + candidate.descriptor : '');
      }), ', ');
    }
    function realUrlInSrcset(value) {
      return srcsetJoined(listMap(srcsetCandidates(value), function (candidate) {
          candidate.url = realUrlInText(candidate.url);
          return candidate;
        }));
    }
    /* Attributes whose value the browser loads from the element
     * itself, connected or not: putting the real address back on
     * the clone would make this browser fetch it directly, outside
     * the proxy, before the clipboard data is even written. Those
     * values are held aside under a data: placeholder that loads
     * nothing and put back into the serialised markup as text, so
     * the recipient still receives the real address and this
     * browser never requests it. A link's href loads nothing and
     * is put back on the element as before. */
    var LOADABLE_ATTRS = {
      src: true, srcset: true, imagesrcset: true, poster: true,
      data: true, background: true, style: true
    };
    function scrubClone(root, held) {
      var changed = false;
      var els = [root];
      var found = nodeTypeOf(root) === 1 ? queryAll(root, '*') : [];
      for (var i = 0; i < found.length; i++) pushItem(els, found[i]);
      listForEach(els, function (el) {
        /* The raw attributes, through the natives: the page-visible
         * attribute list hides the scramjet-attr-* originals and
         * getAttribute answers the original value for a rewritten
         * one, so through those the clone looks already clean and
         * the browser's own copy would carry the proxied href and
         * the encoded original beside it. */
        var names = nativeAttrNames ? nativeAttrNames(el) : null;
        if (!names) {
          if (!el.attributes) return;
          names = [];
          for (var j = 0; j < el.attributes.length; j++) {
            pushItem(names, el.attributes[j].name);
          }
        }
        listForEach(names, function (name) {
          if (indexOfOf(name, 'scramjet-attr-') === 0) {
            if (nativeRemoveAttr) nativeRemoveAttr(el, name);
            else callFn(removeAttr, el, name);
            changed = true;
            return;
          }
          var value = nativeGetAttr
            ? nativeGetAttr(el, name) : callFn(getAttr, el, name);
          if (typeof value === 'string' && indexOfOf(value, '/sj/') !== -1) {
            var real = name === 'srcset' || name === 'imagesrcset'
              ? realUrlInSrcset(value)
              : realUrlInText(value, true);
            if (real !== value) {
              var loadable = LOADABLE_ATTRS[name] ||
                (name === 'href' && localNameOf(el) !== 'a' &&
                 localNameOf(el) !== 'area');
              if (loadable && held) {
                var token = 'yoroxy-held-' + held.length + '-' +
                  numberToString(dateNow(), 36);
                var placeholder = name === 'style'
                  ? '--yoroxy-held:' + token : 'data:,' + token;
                pushItem(held, { placeholder: placeholder, real: real });
                if (nativeSetAttr) nativeSetAttr(el, name, placeholder);
                else callFn(setAttr, el, name, placeholder);
              } else if (nativeSetAttr) nativeSetAttr(el, name, real);
              else callFn(setAttr, el, name, real);
              changed = true;
            }
          }
        });
      });
      return changed;
    }
    /* ---- paste, drop and insertHTML -------------------------------------- */
    /*
     * The mirror of the scrub above. Copy and drag hand the real
     * address out; pasting or dropping that rich text back into a
     * contentEditable, or pasting a link copied anywhere else,
     * inserts it natively - the browser builds the nodes itself,
     * no JS API the rewriting hooks is crossed, and an img loads
     * the real address directly while a link stands in the
     * document with the real href. execCommand('insertHTML') and
     * insertImage cross no hook either, and createLink writes the
     * address it is given raw. innerHTML, insertAdjacentHTML,
     * outerHTML, setHTML, setHTMLUnsafe, Document.parseHTML,
     * createContextualFragment, DOMParser and document.write
     * all stand rewritten already, and a textarea, an input
     * and a plain-text paste insert text only.
     *
     * The insertion is therefore taken over only where it would
     * place an absolute or protocol-relative address in the
     * document (a relative one in pasted markup resolves against
     * this app's origin, measured, and stands natively; a page's
     * own insertHTML resolves relative addresses against the
     * document base, which can name the real site, so there a
     * relative address is taken over too). The markup is parsed
     * in a template - the innerHTML rewriting runs over it there
     * exactly as it does for a page's own innerHTML, stash
     * originals included - what the rewriting does not reach is
     * put in proxied form here, and the result is serialised
     * from the raw attributes and inserted with the native
     * insertHTML, so the edit keeps the browser's own undo,
     * selection and input event. A paste or drop is judged at
     * beforeinput, after the page's paste, drop and beforeinput
     * handlers have had their say: one that prevented the
     * default keeps its insertion, and a file paste, a plain
     * text paste and markup carrying no such address all stand
     * native. The price is the input event's inputType (the
     * native insertHTML reports none, not insertFromPaste) and,
     * for a move drag within the editor, an undo that removes
     * the inserted copy without restoring the source the browser
     * already deleted (deleteByDrag stands).
     *
     * Pasted markup is also sanitised as the browser's own paste
     * sanitises it (measured): script, style, link, meta, title,
     * base, object, embed, applet, frame and use elements, event
     * handler attributes, javascript: / vbscript: addresses and
     * an iframe's srcdoc come off, and a noscript is unwrapped
     * to the children the native paste extracts. A fencedframe
     * comes off with the object and embed: its src stands taken
     * off by the attribute table, as theirs does, so the element
     * could only stand inert. A page's own
     * insertHTML is not sanitised: it is the page's markup, as
     * with innerHTML, and only its addresses are rewritten.
     * A permission element comes off on either route, as the
     * rewriting takes it off markup (PERMISSION_ELEMENTS
     * above), and its presence alone brings the insertion
     * here even where no address in it would.
     */
    /* The attribute names judged here are the vendor table's
     * own (boot.htmlRuleAttrs, from $scramjet.htmlRules), so a
     * name the rewriter rewrites - attributionsrc, the SMIL
     * values/to/from/by, the presentation attributes,
     * pluginspage/pluginurl and their kin - is judged here
     * without a second table to keep in step. What stands
     * here is only the value grammar of each name, the names
     * in the table that carry no load or navigation address,
     * and the load attributes the table does not reach
     * (usemap, a menuitem icon, a head profile, an applet
     * code / object, a math altimg), which the scrub below
     * puts in proxied form itself. A name is
     * judged on any element, as before: the table's tag list
     * says where the rewriter rewrites it, and a plain
     * address standing on another element is still a plain
     * address in a load position's name. Without the table
     * every name is judged, so the gate fails closed. */
    var INSERT_VENDOR_ATTRS = null;
    if (arrayIsArray(boot.htmlRuleAttrs)) {
      INSERT_VENDOR_ATTRS = {};
      listForEach(boot.htmlRuleAttrs, function (name) {
        INSERT_VENDOR_ATTRS[stringToLowerCase(NativeString(name))] = true;
      });
    }
    var INSERT_EXTRA_ATTRS = {
      usemap: true, icon: true, profile: true, code: true,
      object: true, altimg: true
    };
    var INSERT_NON_URL_ATTRS = {
      sandbox: true, integrity: true, nonce: true, csp: true,
      credentialless: true, target: true
    };
    /* The presentation attributes and the style-side url()
     * properties (the hyphen forms CSS_URL_PROPERTIES names
     * below): a value in either grammar loads from its url(),
     * so both are judged and rewritten as CSS. content,
     * background and src are not here: a meta content and a
     * plain background or src address stand in the single-
     * address grammar, and only a SMIL value animating one
     * in url() form is CSS (insertSmilIsCss below). */
    var INSERT_CSS_ATTRS = {
      style: true, fill: true, stroke: true, 'clip-path': true,
      filter: true, mask: true, marker: true,
      'marker-start': true, 'marker-mid': true,
      'marker-end': true, cursor: true,
      'color-profile': true, 'enable-background': true,
      'background-image': true, 'border-image': true,
      'border-image-source': true, 'list-style': true,
      'list-style-image': true, 'mask-image': true,
      'mask-border': true, 'mask-border-source': true,
      '-webkit-mask': true, '-webkit-mask-image': true,
      'shape-outside': true, 'offset-path': true,
      offset: true, 'backdrop-filter': true,
      '-webkit-backdrop-filter': true,
      '-webkit-box-reflect': true,
      '-webkit-mask-box-image': true,
      '-webkit-mask-box-image-source': true,
      '-webkit-border-image': true
    };
    var INSERT_LIST_ATTRS = {
      attributionsrc: true, archive: true, ping: true
    };
    var INSERT_SMIL_ATTRS = {
      values: true, to: true, from: true, by: true
    };
    function insertAttrIsUrl(name) {
      if (INSERT_NON_URL_ATTRS[name]) return false;
      if (INSERT_EXTRA_ATTRS[name]) return true;
      return !INSERT_VENDOR_ATTRS || !!INSERT_VENDOR_ATTRS[name];
    }
    /* The keys a meta URL address is named by - a media
     * address (og:image and kin) and the canonical og:url /
     * twitter:url alike: property, name and itemprop are all
     * read, as a meta can carry more than one of them and any
     * one can be the URL key. A listed key's relative address
     * is judged at insertion like its absolute one; an
     * absolute address standing as a meta's whole content is
     * put in proxied form under any key, listed or not, so
     * the plain address never stands in the document - the
     * stash beside it answers the page's reads. The document
     * scrub below reads the same list. */
    var META_URL_KEYS = [
      'og:url', 'twitter:url',
      'og:image', 'og:image:url', 'og:image:secure_url',
      'og:video', 'og:video:url', 'og:video:secure_url',
      'og:audio', 'og:audio:url', 'og:audio:secure_url',
      'twitter:image', 'twitter:image:src', 'twitter:player',
      'twitter:player:stream', 'msapplication-tileimage',
      'msapplication-config', 'msapplication-starturl',
      'msapplication-square70x70logo',
      'msapplication-square150x150logo',
      'msapplication-wide310x150logo',
      'msapplication-square310x310logo',
      'thumbnail', 'image'
    ];
    function metaUrlKey(el) {
      return listSome(['property', 'name', 'itemprop'], function (attr) {
        var key = callFn(getAttr, el, attr);
        return !!key &&
          indexOfOf(META_URL_KEYS, stringToLowerCase(key)) !== -1;
      });
    }
    var INSERT_REMOVE = {
      script: true, style: true, link: true, meta: true,
      title: true, base: true, object: true, embed: true,
      applet: true, frame: true, frameset: true, use: true,
      fencedframe: true, camera: true, microphone: true,
      geolocation: true, usermedia: true
    };
    var INSERT_VOID = {
      area: true, base: true, br: true, col: true, embed: true,
      hr: true, img: true, input: true, link: true, meta: true,
      param: true, source: true, track: true, wbr: true
    };
    var INSERT_RAW_TEXT = {
      script: true, style: true, xmp: true, iframe: true,
      noembed: true, noframes: true, plaintext: true
    };
    /* The native execCommand, captured by its wrapper below, so
     * an insertion taken over here is not judged a second time
     * by that wrapper. */
    var nativeExecCommandFn = null;

    /* 'absolute' for an address naming its own http(s) host,
     * 'relative' for a reference the document base would
     * resolve, null for a fragment, an empty value or another
     * scheme (data:, blob:, mailto:, javascript: and their
     * kin stand as written). Judged by the URL parser, never
     * matched against the raw text, as schemeOf judges: the
     * parser strips tabs and newlines anywhere and leading
     * C0 controls and spaces, and reads a backslash as a
     * slash in a special scheme, so https:\\host, \\host,
     * https:/\host, a C0-led https:// and ht\ttps:// all
     * resolve to the real host in the browser and must judge
     * absolute here. Dummy bases tell the kinds apart: an
     * address naming its own host resolves to the same href
     * against either dummy host, a relative reference to
     * each dummy's own. Both schemes are tried, as a
     * scheme-only form (http:host) names its host only
     * against a base of the other scheme. */
    function insertUrlKind(value) {
      if (typeof value !== 'string') return null;
      var text = stringReplace(value, /[\t\n\r]/g, '');
      var start = 0;
      var end = text.length;
      while (start < end && stringCharCodeAt(text, start) <= 0x20) start++;
      while (end > start && stringCharCodeAt(text, end - 1) <= 0x20) end--;
      text = sliceOf(text, start, end);
      if (!text || stringCharAt(text, 0) === '#') return null;
      try {
        var a = new NativeURL(value, 'http://a.invalid/');
        if (a.protocol !== 'http:' && a.protocol !== 'https:') {
          return null;
        }
        if (a.href === new NativeURL(value, 'http://b.invalid/').href) {
          return 'absolute';
        }
        return new NativeURL(value, 'https://a.invalid/').href ===
          new NativeURL(value, 'https://b.invalid/').href
          ? 'absolute' : 'relative';
      } catch (err) {
        return null;
      }
    }
    /* A data: document in a frame loads its own markup as it
     * stands, real addresses inside it included, and a blob:
     * address naming another origin stands plain in a load
     * position: the rewriting encodes both whole, as innerHTML
     * leaves them. */
    function insertEncodedWhole(name, value) {
      var scheme = schemeOf(value);
      if ((name === 'src' || name === 'data') &&
          scheme === 'data:') {
        try {
          return regexpTest(/^data:(?:text\/html|application\/xhtml)/i, new NativeURL(value).href);
        } catch (err) {
          return false;
        }
      }
      if (scheme !== 'blob:') return false;
      var origin = null;
      try {
        origin = blobEmbeddedOrigin(new NativeURL(value).href);
      } catch (err) { /* no origin named */ }
      return !!origin && origin !== 'null' && origin !== appOrigin;
    }
    /* A meta refresh value split at its first url=, the target
     * unquoted, or null where it names no target. */
    function insertRefresh(value) {
      var match = regexpExec(/^(.*?url\s*=\s*)(.+)$/i, value);
      return match
        ? [match[1], stringReplace(match[2], /^['"]|['"]$/g, '')] : null;
    }
    function insertAttrNames(el) {
      var names = nativeAttrNames ? nativeAttrNames(el) : null;
      if (names) return names;
      return getAttrNames ? callFn(getAttrNames, el) : [];
    }
    /* Every element under root, template contents included: a
     * nested template's markup is inert until a page clones it,
     * and then it stands as it was left here. */
    function insertElements(root, comments) {
      var out = [];
      var stack = [];
      var children = childNodesOf(root) || [];
      for (var i = children.length - 1; i >= 0; i--) pushItem(stack, children[i]);
      while (stack.length) {
        var node = listPop(stack);
        if (!node || nodeTypeOf(node) !== 1) {
          if (comments && node && nodeTypeOf(node) === 8) {
            pushItem(comments, node);
          }
          continue;
        }
        pushItem(out, node);
        var tplContent = localNameOf(node) === 'template'
          ? templateContentOf(node) : null;
        var kids = (tplContent
          ? childNodesOf(tplContent) : childNodesOf(node)) || [];
        for (var j = kids.length - 1; j >= 0; j--) pushItem(stack, kids[j]);
      }
      return out;
    }
    function insertSrcsetHas(value, includeRelative) {
      return listSome(srcsetCandidates(value), function (candidate) {
        return insertKindMatters(
          insertUrlKind(candidate.url), includeRelative);
      });
    }
    function insertKindMatters(kind, includeRelative) {
      return kind === 'absolute' ||
        (includeRelative && kind === 'relative');
    }
    /* Whether one CSS address, as scanCss reads it out of a
     * url(), an @import or an image-set() string, is of the
     * judged kind. The address is unescaped first, as the
     * rewriting unescapes it, and judged by the URL parser,
     * so an escaped url identifier, an image-set() string
     * and a backslash address judge as the browser loads
     * them. A blob: naming this site's own origin stands
     * plain in a load position and is encoded whole by the
     * rewriting, so it judges as an absolute address does. */
    function insertCssUrlMatters(raw, includeRelative) {
      var text = stringTrim(cssUnescape(raw));
      if (!text || stringCharAt(text, 0) === '#' ||
          isProxiedCssUrl(text)) return false;
      if (schemeOf(text) === 'blob:') {
        var here = currentRealUrl();
        return !!here && blobEmbeddedOrigin(text) === here.origin;
      }
      return insertKindMatters(insertUrlKind(text), includeRelative);
    }
    /* The CSS scanner the rewriting itself uses, in its
     * judging mode: every address it would rewrite is handed
     * to the judge above, so the gate reads CSS exactly as
     * the rewriting does instead of by a second pattern. */
    function insertCssHas(text, includeRelative) {
      if (typeof text !== 'string' ||
          (indexOfOf(text, '(') === -1 && indexOfOf(text, '@') === -1 &&
           indexOfOf(text, '--') === -1 &&
           !regexpTest(/initial-value/i, text))) {
        return false;
      }
      var found = false;
      scanCss(text, null, 'judge', false, function (raw) {
        if (!found && insertCssUrlMatters(raw, includeRelative)) {
          found = true;
        }
      });
      return found;
    }
    /* A space-separated address list (attributionsrc,
     * archive, ping): any token of the judged kind. */
    function insertListHas(value, includeRelative) {
      return listSome(stringSplit(value, /\s+/), function (token) {
        return !!token && insertKindMatters(
          insertUrlKind(token), includeRelative);
      });
    }
    function insertProxiedList(value) {
      return listJoin(listMap(listFilter(stringSplit(value, /\s+/), NativeBoolean), function (token) {
          var abs = insertUrlKind(token) === 'absolute'
            ? toAbsolute(token) : null;
          return abs ? proxiedTarget(abs) : token;
        }), ' ');
    }
    /* A SMIL animate/set/animateColor value: what it
     * animates is named by attributeName, and the value is
     * read in that attribute's grammar - a list, a srcset,
     * a CSS value or a single address, semicolon-separated
     * in values - as the vendor table's SMIL rule reads it.
     * Animating a name that carries no address judges
     * nothing, a url() in such a value included: the CSS
     * grammar stands only where the named property is one
     * whose style value loads from url(). background and
     * src stand in both grammars, judged by the form the
     * part carries, as the vendor rule judges them. The
     * element name is read lower-cased: an SVG animateColor
     * stands as that local name, not the lower-case
     * spelling an HTML element carries. */
    function insertIsSmil(local) {
      if (!local) return false;
      var lower = stringToLowerCase(local);
      return lower === 'animate' || lower === 'set' ||
        lower === 'animatecolor';
    }
    function insertSmilIsCss(target, part) {
      if (target === 'background' || target === 'src') {
        return regexpTest(/url\s*\(/i, part);
      }
      return target === 'content' || !!INSERT_CSS_ATTRS[target];
    }
    function insertSmilTarget(el) {
      var name = callFn(getAttr, el, 'attributeName');
      return name ? stringToLowerCase(name) : null;
    }
    function insertSmilParts(name, value) {
      return name === 'values' ? stringSplit(value, ';') : [value];
    }
    function insertSmilHas(el, name, value, includeRelative) {
      var target = insertSmilTarget(el);
      if (!target) return false;
      return listSome(insertSmilParts(name, value), function (part) {
        if (INSERT_LIST_ATTRS[target]) {
          return insertListHas(part, includeRelative);
        }
        if (target === 'srcset' || target === 'imagesrcset') {
          return insertSrcsetHas(part, includeRelative);
        }
        if (insertSmilIsCss(target, part)) {
          return insertCssHas(part, includeRelative);
        }
        if (!insertAttrIsUrl(target) ||
            INSERT_SMIL_ATTRS[target]) return false;
        return insertKindMatters(
          insertUrlKind(stringTrim(part)), includeRelative) ||
          insertEncodedWhole(target, stringTrim(part));
      });
    }
    function insertSmilRewrite(el, name, value) {
      var target = insertSmilTarget(el);
      return listJoin(listMap(insertSmilParts(name, value), function (part) {
        if (INSERT_LIST_ATTRS[target]) {
          return insertProxiedList(part);
        }
        if (target === 'srcset' || target === 'imagesrcset') {
          return insertProxiedSrcset(part);
        }
        if (insertSmilIsCss(target, part)) return rewriteCssText(part);
        var trimmed = stringTrim(part);
        var abs = insertUrlKind(trimmed) === 'absolute'
          ? toAbsolute(trimmed) : null;
        if (!abs) return part;
        var lead = sliceOf(part, 0, indexOfOf(part, trimmed));
        return lead + proxiedTarget(abs) +
          sliceOf(part, lead.length + trimmed.length);
      }), ';');
    }
    /* An import map's or speculation rules' JSON: every
     * string in it, keys included (a scope and an integrity
     * key name an address), except a speculation where
     * pattern, which is matching text against the page's
     * own addresses and stays readable as the rewriting
     * leaves it. Unparseable JSON loads nothing. */
    function insertJsonScriptType(el) {
      if (localNameOf(el) !== 'script') return null;
      var type = stringToLowerCase(stringReplace((callFn(getAttr, el, 'type') || ''), /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''));
      return type === 'importmap' || type === 'speculationrules'
        ? type : null;
    }
    function insertJsonWalk(node, visit) {
      if (typeof node === 'string') {
        visit(node);
        return;
      }
      if (arrayIsArray(node)) {
        listForEach(node, function (item) {
          insertJsonWalk(item, visit);
        });
        return;
      }
      if (node && typeof node === 'object') {
        listForEach(objectKeys(node), function (key) {
          if (key === 'where') return;
          visit(key);
          insertJsonWalk(node[key], visit);
        });
      }
    }
    function insertJsonHas(text, includeRelative) {
      var parsed;
      try {
        parsed = jsonParse(text);
      } catch (err) {
        return false;
      }
      var found = false;
      insertJsonWalk(parsed, function (value) {
        if (!found && insertKindMatters(
            insertUrlKind(value), includeRelative)) {
          found = true;
        }
      });
      return found;
    }
    /* The JSON with its absolute addresses in proxied form,
     * or null where none stands plain: the template parse's
     * rewriting reaches this text as it reaches innerHTML,
     * and only a form it does not read (a type value padded
     * with spaces, which the browser still reads as the
     * JSON type) is put in proxied form here. A where
     * pattern stands as written, as above. */
    function insertJsonRewrite(text) {
      var parsed;
      try {
        parsed = jsonParse(text);
      } catch (err) {
        return null;
      }
      var changed = false;
      var rewrite = function (value) {
        if (insertUrlKind(value) !== 'absolute' ||
            insertIsProxied(value)) return value;
        var abs = toAbsolute(value);
        if (!abs) return value;
        changed = true;
        return proxiedTarget(abs);
      };
      var walk = function (node) {
        if (typeof node === 'string') return rewrite(node);
        if (arrayIsArray(node)) return listMap(node, walk);
        if (node && typeof node === 'object') {
          var out = {};
          listForEach(objectKeys(node), function (key) {
            if (key === 'where') {
              out[key] = node[key];
              return;
            }
            out[rewrite(key)] = walk(node[key]);
          });
          return out;
        }
        return node;
      };
      var result = walk(parsed);
      return changed ? jsonStringify(result) : null;
    }
    /* Whether inserting this fragment as it stands would place
     * an address of the judged kind in the document. Judged on
     * the values the page reads back, which for a rewritten
     * attribute is the original the markup carried. */
    function insertNeedsRewrite(root, includeRelative) {
      var els = insertElements(root);
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (isPermissionElement(el)) return true;
        if (localNameOf(el) === 'style' &&
            insertCssHas(el.textContent || '', includeRelative)) {
          return true;
        }
        if (insertJsonScriptType(el) &&
            insertJsonHas(el.textContent || '', includeRelative)) {
          return true;
        }
        var names = insertAttrNames(el);
        for (var j = 0; j < names.length; j++) {
          var name = stringToLowerCase(names[j]);
          if (indexOfOf(name, 'scramjet-attr-') === 0) {
            /* A stash whose attribute itself stands taken off
             * (an embed, object or fencedframe address, a ping,
             * a meta refresh content): the template parse left
             * only the stash, so no attribute name remains for
             * the judging below to reach, and inserting the
             * markup as written would place the address plain
             * in the document. The scrubbed form must stand
             * instead, as it does where another address in the
             * markup brought the gate here. */
            var takenOff = sliceOf(name, 'scramjet-attr-'.length);
            if (!nativeGetAttr ||
                nativeGetAttr(el, takenOff) === null) {
              return true;
            }
            continue;
          }
          if (name === 'srcdoc') return true;
          var value = callFn(getAttr, el, names[j]);
          /* The vendor getAttribute decodes the stash through
           * intrinsics the page can replace; where it answers
           * nothing for an attribute standing plain, the raw
           * value is the address to judge. */
          if (!value && nativeGetAttr) {
            var rawValue = nativeGetAttr(el, names[j]);
            if (rawValue && !insertIsProxied(rawValue)) {
              value = rawValue;
            }
          }
          if (typeof value !== 'string') continue;
          if (name === 'content' && localNameOf(el) === 'meta') {
            var contentKind = insertUrlKind(value);
            if (contentKind === 'absolute' ||
                (metaUrlKey(el) && insertKindMatters(
                  contentKind, includeRelative))) {
              return true;
            }
            var equiv = stringToLowerCase(stringReplace((callFn(getAttr, el, 'http-equiv') || ''), /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''));
            if (equiv === 'refresh') {
              var refresh = insertRefresh(value);
              var target = refresh ? refresh[1]
                : stringReplace(stringTrim(listPop(stringSplit(value, /[;,]/))), /^['"]|['"]$/g, '');
              if (insertKindMatters(
                  insertUrlKind(target), includeRelative)) {
                return true;
              }
            }
          } else if (INSERT_SMIL_ATTRS[name]) {
            if (insertIsSmil(localNameOf(el)) &&
                insertSmilHas(el, name, value, includeRelative)) {
              return true;
            }
          } else if (INSERT_CSS_ATTRS[name]) {
            if (insertCssHas(value, includeRelative)) return true;
          } else if (name === 'srcset' || name === 'imagesrcset') {
            if (insertSrcsetHas(value, includeRelative)) return true;
          } else if (INSERT_LIST_ATTRS[name]) {
            if (insertListHas(value, includeRelative)) return true;
          } else if (insertAttrIsUrl(name)) {
            if (insertKindMatters(insertUrlKind(value),
                includeRelative) ||
                insertEncodedWhole(name, value)) return true;
          }
        }
      }
      return false;
    }
    function insertIsProxied(raw) {
      return typeof raw === 'string' &&
        indexOfOf(raw, framePrefix || '/sj/') !== -1;
    }
    function insertProxiedSrcset(value) {
      return srcsetJoined(listMap(srcsetCandidates(value), function (candidate) {
          var abs = insertUrlKind(candidate.url)
            ? toAbsolute(candidate.url) : null;
          if (abs) candidate.url = proxiedTarget(abs);
          return candidate;
        }));
    }
    /* The fragment with every address in proxied form: the
     * template parse's own rewriting stands, and what it does
     * not reach (a MathML link, a menuitem icon, a ping it left
     * standing) is put in the same form here, original stashed
     * beside it as the rewriting stashes its own. */
    function insertScrub(root, sanitize) {
      var comments = sanitize ? [] : null;
      var els = insertElements(root, comments);
      if (comments) {
        listForEach(comments, function (node) { removeNode(node); });
      }
      listForEach(els, function (el) {
        var local = localNameOf(el);
        if (sanitize && local === 'plaintext') {
          el.replaceWith(callFn(nativeCreateTextNode, patchDocument,
            el.textContent || ''));
          return;
        }
        if (sanitize && local === 'noscript') {
          var parent = parentNodeOf(el);
          if (parent) {
            var firstChild;
            while ((firstChild = (childNodesOf(el) || [])[0])) {
              callFn(nativeInsertBefore, parent, firstChild, el);
            }
            removeNode(el);
          }
          return;
        }
        if ((sanitize && INSERT_REMOVE[local]) ||
            isPermissionElement(el)) {
          removeNode(el);
          return;
        }
        if (local === 'style' &&
            insertCssHas(el.textContent || '', false)) {
          el.textContent = rewriteCssText(el.textContent);
        }
        if (!sanitize && insertJsonScriptType(el)) {
          var json = insertJsonRewrite(el.textContent || '');
          if (json !== null) {
            if (nativeSetAttr) {
              nativeSetAttr(el, 'scramjet-attr-script-source-src',
                stashEncode(el.textContent || ''));
            }
            el.textContent = json;
          }
        }
        listForEach(sliceOf(insertAttrNames(el)), function (name) {
          var lower = stringToLowerCase(name);
          var raw = nativeGetAttr ? nativeGetAttr(el, name) : null;
          var value = callFn(getAttr, el, name);
          if (!value && raw && !insertIsProxied(raw)) value = raw;
          var drop = function () {
            if (nativeRemoveAttr) nativeRemoveAttr(el, name);
            else callFn(removeAttr, el, name);
            if (nativeRemoveAttr) {
              nativeRemoveAttr(el, 'scramjet-attr-' + name);
            }
          };
          if (sanitize && (regexpTest(/^on/, lower) || lower === 'srcdoc')) {
            drop();
            return;
          }
          if (typeof value !== 'string') return;
          var bare = sanitize ? stringReplace(value, /[\t\n\r]/g, '') : '';
          if (sanitize && insertAttrIsUrl(lower) &&
              !INSERT_CSS_ATTRS[lower] &&
              regexpTest(/^\s*(?:javascript|vbscript)\s*:/i, bare)) {
            drop();
            return;
          }
          if (sanitize &&
              (insertIsSmil(local) ||
               (local && (stringToLowerCase(local) ===
                 'animatetransform' ||
                 stringToLowerCase(local) ===
                 'animatemotion'))) &&
              (lower === 'values' || lower === 'to' ||
               lower === 'from' || lower === 'by') &&
              regexpTest(/(?:javascript|vbscript)\s*:/i, bare)) {
            drop();
            return;
          }
          if (lower === 'ping' && raw) {
            /* A ping standing plain is taken off the element
             * and stashed, as the rewriting leaves it; the
             * patch sends it through the proxy on click. */
            if (nativeSetAttr) {
              nativeSetAttr(el, 'scramjet-attr-ping', stashEncode(value));
            }
            if (nativeRemoveAttr) nativeRemoveAttr(el, 'ping');
            else callFn(removeAttr, el, 'ping');
            return;
          }
          if (INSERT_CSS_ATTRS[lower]) {
            /* A presentation attribute's url(...) and a style
             * value alike: what the template rewriting reached
             * stands proxied and judges nothing here, and what
             * it did not reach (an escaped url identifier, say)
             * is rewritten from the original. */
            if (raw && nativeSetAttr && insertCssHas(raw, false)) {
              nativeSetAttr(el, 'scramjet-attr-' + name,
                stashEncode(value));
              nativeSetAttr(el, name, rewriteCssText(value));
            }
            return;
          }
          if (lower === 'content' && local === 'meta') {
            var equiv = stringToLowerCase(stringReplace((callFn(getAttr, el, 'http-equiv') || ''), /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''));
            if (equiv === 'refresh') {
              var refresh = insertRefresh(value);
              if (refresh) {
                var absRefresh = insertUrlKind(refresh[1])
                  ? toAbsolute(refresh[1]) : null;
                if (absRefresh && nativeSetAttr) {
                  nativeSetAttr(el, 'scramjet-attr-content',
                    stashEncode(value));
                  nativeSetAttr(el, 'content',
                    refresh[0] + proxiedTarget(absRefresh));
                }
              }
            } else if (raw && nativeSetAttr &&
                insertUrlKind(raw) === 'absolute' &&
                !insertIsProxied(raw)) {
              var absMetaUrl = toAbsolute(value) || toAbsolute(raw);
              if (absMetaUrl) {
                nativeSetAttr(el, 'scramjet-attr-content',
                  stashEncode(value));
                nativeSetAttr(el, 'content',
                  proxiedTarget(absMetaUrl));
              }
            }
            return;
          }
          if (INSERT_SMIL_ATTRS[lower]) {
            if (insertIsSmil(local) &&
                raw && nativeSetAttr && !insertIsProxied(raw) &&
                insertSmilHas(el, lower, raw, false)) {
              nativeSetAttr(el, 'scramjet-attr-' + name,
                stashEncode(value));
              nativeSetAttr(el, name,
                insertSmilRewrite(el, lower, value));
            }
            return;
          }
          if (!insertAttrIsUrl(lower) || !nativeSetAttr) return;
          if (INSERT_LIST_ATTRS[lower]) {
            if (raw && !insertIsProxied(raw) &&
                insertListHas(raw, false)) {
              nativeSetAttr(el, 'scramjet-attr-' + name,
                stashEncode(value));
              nativeSetAttr(el, name, insertProxiedList(value));
            }
            return;
          }
          if (lower === 'srcset' || lower === 'imagesrcset') {
            if (raw && !insertIsProxied(raw) &&
                insertSrcsetHas(raw, false)) {
              nativeSetAttr(el, 'scramjet-attr-' + name,
                stashEncode(value));
              nativeSetAttr(el, name, insertProxiedSrcset(value));
            }
            return;
          }
          if (raw && !insertIsProxied(raw) &&
              insertEncodedWhole(lower, raw)) {
            /* Encoded whole, as the rewriting encodes a data:
             * or blob: address it reaches. */
            var origin = '';
            try {
              var here = getLocation(o).origin;
              if (here && here !== 'null') origin = here;
            } catch (err) { /* the path form stands */ }
            nativeSetAttr(el, 'scramjet-attr-' + name,
              stashEncode(value));
            nativeSetAttr(el, name,
              origin + framePrefix + codecEncode(stringTrim(value)));
            return;
          }
          if (raw && insertUrlKind(raw) === 'absolute' &&
              !insertIsProxied(raw)) {
            var abs = toAbsolute(value) || toAbsolute(raw);
            if (abs) {
              nativeSetAttr(el, 'scramjet-attr-' + name,
                stashEncode(value));
              nativeSetAttr(el, name, proxiedTarget(abs));
            }
          }
        });
      });
    }
    function insertEscape(text) {
      return stringReplace(stringReplace(text, /&/g, '&amp;'), /\u00a0/g, '&nbsp;');
    }
    function insertEscapeText(text) {
      return stringReplace(stringReplace(insertEscape(text), /</g, '&lt;'), />/g, '&gt;');
    }
    function insertEscapeAttr(text) {
      return stringReplace(insertEscape(text), /"/g, '&quot;');
    }
    /* The fragment serialised from the raw attributes the
     * browser holds, stash originals included: the page-visible
     * serialisation hands the real addresses back, and inserting
     * that is the hole being closed. */
    function insertSerialize(node) {
      var type = nodeTypeOf(node);
      if (type === 3) return insertEscapeText(nodeDataOf(node));
      if (type === 8) return '<!--' + nodeDataOf(node) + '-->';
      if (type !== 1) return '';
      var el = node;
      var local = localNameOf(el);
      var tag = namespaceOf(el) === 'http://www.w3.org/1999/xhtml'
        ? local : tagNameOf(el);
      var out = '<' + tag;
      listForEach(insertAttrNames(el), function (name) {
        var value = nativeGetAttr
          ? nativeGetAttr(el, name) : callFn(getAttr, el, name);
        out += ' ' + name + '="' +
          insertEscapeAttr(value == null ? '' : NativeString(value)) + '"';
      });
      out += '>';
      if (INSERT_VOID[local] &&
          namespaceOf(el) === 'http://www.w3.org/1999/xhtml') {
        return out;
      }
      if (INSERT_RAW_TEXT[local]) {
        /* The text as the page reads it can hand the original
         * back (a JSON script's stash, a style's unrewritten
         * form), so a judged text is put in proxied form at
         * serialisation, where the raw form is what stands. */
        var rawText = el.textContent || '';
        if (insertJsonScriptType(el)) {
          rawText = insertJsonRewrite(rawText) || rawText;
        } else if (local === 'style' &&
            insertCssHas(rawText, false)) {
          rawText = rewriteCssText(rawText);
        }
        return out + rawText + '</' + tag + '>';
      }
      var tplContent = local === 'template'
        ? templateContentOf(el) : null;
      var kids = (tplContent
        ? childNodesOf(tplContent) : childNodesOf(el)) || [];
      if (local === 'title' || local === 'textarea') {
        var text = '';
        for (var i = 0; i < kids.length; i++) {
          text += nodeTypeOf(kids[i]) === 3 ? nodeDataOf(kids[i]) : '';
        }
        return out + stringReplace(insertEscape(text), /</g, '&lt;') +
          '</' + tag + '>';
      }
      for (var j = 0; j < kids.length; j++) {
        out += insertSerialize(kids[j]);
      }
      return out + '</' + tag + '>';
    }
    function insertSerializeChildren(root) {
      var out = '';
      var kids = childNodesOf(root) || [];
      for (var i = 0; i < kids.length; i++) out += insertSerialize(kids[i]);
      return out;
    }
    /* A permission element named in markup, as the rewriting's
     * own innerHTML gate names one: the template parse below
     * already stands with the element replaced by a comment,
     * so the parsed fragment cannot say it was there, and an
     * insertion carrying only one would stand native and
     * place it as written. The name in text or an attribute
     * value takes the insertion over too; the serialised
     * form stands in its place either way. */
    function insertNamesPermissionElement(html) {
      return typeof html === 'string' &&
        regexpTest(/<(?:camera|microphone|geolocation|usermedia)[\s/>]/i, html);
    }
    /* Markup with its addresses in proxied form, or null where
     * the insertion stands native: no address of the judged
     * kind in it, or no native attribute access to serialise
     * the raw form with. */
    function rewrittenInsertHtml(html, sanitize, includeRelative) {
      if (typeof html !== 'string' || !html ||
          !nativeGetAttr || !nativeAttrNames) return null;
      var tpl = createElement('template');
      tpl.innerHTML = html;
      if (!insertNeedsRewrite(tpl.content, includeRelative) &&
          !insertNamesPermissionElement(html)) return null;
      insertScrub(tpl.content, sanitize);
      return insertSerializeChildren(tpl.content);
    }
    /* The named accessors for frame elements markup is about
     * to insert through the browser's own editing insertion,
     * seeded before it runs (syncFrameAccessors): the input
     * event fires inside the insertion, so a sync after it
     * returns would leave a handler - and the inserting
     * script itself, in the same task - holding the real
     * child window, its document readable once it loads. A
     * name whose insertion does not stand keeps its accessor,
     * answering as a removed child's name answers. */
    function seedInsertedFrameNames(html) {
      if (typeof html !== 'string' ||
          !regexpTest(/<(?:iframe|frame|object|embed)[\s/>]/i, html)) {
        return;
      }
      try {
        var tpl = createElement('template');
        tpl.innerHTML = html;
        var names = [];
        listForEach(queryAll(tpl.content, 'iframe,frame,object,embed'), function (el) {
          var name = callFn(getAttr, el, 'name');
          if (name) pushItem(names, name);
        });
        if (names.length) syncFrameAccessors(names);
      } catch (err) { /* the observer sync stands */ }
    }
    /* The native editing command, bypassing the wrapper below
     * so an insertion taken over here is not judged again. */
    function nativeExec() {
      var fn = nativeExecCommandFn || patchDocument.execCommand;
      return applyFn(fn, patchDocument, arguments);
    }
    install(function () {
      /* A DownloadURL entry is refused where it is written,
       * not only taken off at dragstart below: the scrub
       * listener stands on the window in the bubble phase, so
       * a page handler registered on the window after it - or
       * an ondragstart assigned there - runs after the scrub
       * and could write the entry back for the browser to
       * download directly on a drop to the desktop. The type
       * is judged as the native call converts it, in any
       * letter case (the browser stores the type lowercased),
       * and a refused write answers undefined as a stored one
       * does, leaving no entry in types. Every other type
       * stands native, conversion and refusal included: a
       * short argument list and a wrong receiver are handed
       * to the native call to refuse as it refuses them. The
       * Firefox file-promise address type stands refused the
       * same way where the browser carries mozSetDataAt; a
       * current Firefox does not hand it to a page, so there
       * the wrap is simply not installed and the member stays
       * absent. The dragstart clear below stands as the
       * backstop for an entry written any other way. */
      if (o.DataTransfer && nativeDataTransferSetData) {
        installWrapper(o.DataTransfer.prototype, 'setData',
          function (type, data) {
            if (arguments.length < 2 ||
                !isInstance(this, o.DataTransfer)) {
              return applyFn(nativeDataTransferSetData, this,
                arguments);
            }
            var format = NativeString(type);
            if (stringToLowerCase(format) === 'downloadurl') {
              return undefined;
            }
            return callFn(nativeDataTransferSetData, this,
              format, data);
          });
      }
      if (o.DataTransfer &&
          typeof nativeDataTransferMozSetDataAt === 'function') {
        installWrapper(o.DataTransfer.prototype, 'mozSetDataAt',
          function (format, data, index) {
            if (arguments.length < 3 ||
                !isInstance(this, o.DataTransfer)) {
              return applyFn(nativeDataTransferMozSetDataAt,
                this, arguments);
            }
            var type = NativeString(format);
            if (stringToLowerCase(type) ===
                'application/x-moz-file-promise-url') {
              return undefined;
            }
            return callFn(nativeDataTransferMozSetDataAt, this,
              type, data, index);
          });
      }
      callFn(nativeAddEventListener, o, 'dragstart', function (ev) {
        var dt;
        try {
          if (eventDefaultPrevented(ev)) return;
          dt = nativeDragDataTransfer
            ? callFn(nativeDragDataTransfer, ev) : ev.dataTransfer;
        } catch (err) {
          /* Unreadable through the native accessors: the drag
           * is refused whole, as a clear that fails refuses
           * it below, rather than carry a DownloadURL entry
           * the judgement never saw. The price is that drag. */
          preventEventDefault(ev);
          return;
        }
        if (!dt) return;
        /* A DownloadURL entry names the address the browser
         * itself downloads on a drop to the desktop, outside
         * the service worker: the real address a page writes
         * there would be fetched directly, and the proxied
         * form would only 404, so the entry comes off whole
         * and a drag to the desktop saves nothing. The native
         * clearData stands captured: a page handler running
         * before this one could replace the method on the
         * event's dataTransfer with a throwing stand-in, and
         * the entry stood. A clear that still fails - a
         * dataTransfer that is not the browser's own - refuses
         * the drag whole rather than leave the entry standing:
         * the price is that drag. */
        try {
          if (nativeDataTransferClearData) {
            callFn(nativeDataTransferClearData, dt,
              'DownloadURL');
          } else if (typeof dt.clearData === 'function') {
            dt.clearData('DownloadURL');
          }
        } catch (err) {
          preventEventDefault(ev);
          return;
        }
        try {
          listForEach(['text/uri-list', 'text/plain', 'text/html'], function (type) {
            var data = '';
            try {
              data = dataTransferGetData(dt, type) || '';
            } catch (err) { /* unreadable */ }
            if (!data || indexOfOf(data, '/sj/') === -1 &&
                indexOfOf(data, 'scramjet-attr-') === -1) return;
            var real = data;
            if (type === 'text/html') {
              /* A srcset in the dragged markup keeps its
               * descriptors and commas (realUrlInSrcset); the
               * stash attributes come off whole. */
              real = stringReplace(stringReplace(stringReplace(stringReplace(real, /\b(srcset|imagesrcset)(\s*=\s*")([^"]*)"/gi,
                function (whole, name, eq, value) {
                  return name + eq + realUrlInSrcset(value) + '"';
                }), /\b(srcset|imagesrcset)(\s*=\s*')([^']*)'/gi,
                function (whole, name, eq, value) {
                  return name + eq + realUrlInSrcset(value) + "'";
                }), /\s+scramjet-attr-[a-z0-9-]+="[^"]*"/gi, ''), /\s+scramjet-attr-[a-z0-9-]+='[^']*'/gi, '');
            }
            real = realUrlInText(real);
            if (real !== data) {
              if (nativeDataTransferSetData) {
                callFn(nativeDataTransferSetData, dt,
                  type, real);
              } else {
                dt.setData(type, real);
              }
            }
          });
        } catch (err) { /* the browser's data stands */ }
      });
      var onCopyCut = function (ev) {
        var clipboardData;
        try {
          if (eventDefaultPrevented(ev)) return;
          clipboardData = nativeClipboardData
            ? callFn(nativeClipboardData, ev) : ev.clipboardData;
        } catch (err) { return; }
        if (!clipboardData) return;
        try {
          /* Data the page set itself is the page's: native copy data
           * is not readable back in the event, so anything present
           * came from a page handler that ran before this one. */
          if (dataTransferGetData(clipboardData, 'text/plain') ||
              dataTransferGetData(clipboardData, 'text/html')) return;
          var selection = nativeGetSelection
            ? callFn(nativeGetSelection, o) : null;
          var rangeCount = selection && nativeRangeCount
            ? callFn(nativeRangeCount, selection) : 0;
          if (!selection || !rangeCount ||
              (nativeIsCollapsed &&
               callFn(nativeIsCollapsed, selection))) return;
          var holder = createElement('div');
          for (var i = 0; i < rangeCount; i++) {
            var range = callFn(nativeGetRangeAt, selection, i);
            var fragment = range.cloneContents();
            /* A selection of only a link's text clones no link
             * element, but the browser's own text/html still wraps
             * it in the link as it stands - proxied href and stash
             * included. Wrap the clone in a copy of that link here
             * so scrubClone below puts the real address back and
             * takes the stash off, as it does when the selection
             * includes the link itself. A range reaching outside
             * the link clones the partial link element already. */
            var link = null;
            var node = callFn(nativeCommonAncestor, range);
            while (node && nodeTypeOf(node) !== 1) {
              node = callFn(nativeParentNode, node);
            }
            while (node) {
              if (localNameOf(node) === 'a' &&
                  ((nativeGetAttr && nativeGetAttr(node, 'href')) ||
                   callFn(getAttr, node, 'href'))) {
                link = node;
                break;
              }
              node = callFn(nativeParentElement, node);
            }
            if (link) {
              var rawHref = nativeGetAttr
                ? nativeGetAttr(link, 'href') : null;
              var names = nativeAttrNames ? nativeAttrNames(link) : null;
              var hasStash = listSome((names || []), function (name) {
                return indexOfOf(name, 'scramjet-attr-') === 0;
              });
              if ((rawHref && indexOfOf(rawHref, '/sj/') !== -1) || hasStash) {
                var wrap = createElement('a');
                listForEach((names || []), function (name) {
                  var value = nativeGetAttr(link, name);
                  if (value != null && nativeSetAttr) {
                    nativeSetAttr(wrap, name, value);
                  }
                });
                if (!names && rawHref && nativeSetAttr) {
                  nativeSetAttr(wrap, 'href', rawHref);
                }
                wrap.appendChild(fragment);
                fragment = wrap;
              }
            }
            holder.appendChild(fragment);
          }
          var plain = selection.toString();
          var realPlain = realUrlInText(plain);
          var held = [];
          var scrubbed = scrubClone(holder, held);
          if (!scrubbed && realPlain === plain) return;
          var html = holder.innerHTML;
          listForEach(held, function (entry) {
            html = listJoin(stringSplit(html, entry.placeholder), stringReplace(stringReplace(stringReplace(entry.real, /&/g, '&amp;'), /"/g, '&quot;'), /</g, '&lt;'));
          });
          if (nativeDataTransferSetData) {
            callFn(nativeDataTransferSetData, clipboardData,
              'text/plain', realPlain);
            callFn(nativeDataTransferSetData, clipboardData,
              'text/html', html);
          } else {
            clipboardData.setData('text/plain', realPlain);
            clipboardData.setData('text/html', html);
          }
          preventEventDefault(ev);
          /* A cut whose clipboard data was replaced here still
           * cuts: preventing the default would otherwise leave
           * the selection standing. The deletion goes through
           * the native editing command, so the input event
           * fires and undo restores the cut content, as a native
           * cut leaves them; deleteFromDocument fired neither
           * and undo could not bring the content back. A cut
           * nothing was scrubbed from never reaches this - the
           * browser's own cut ran. */
          if ((nativeEventType
              ? callFn(nativeEventType, ev) : ev.type) === 'cut') {
            var deleted = false;
            try {
              deleted = nativeExec('delete');
            } catch (err) { /* the fallback below stands */ }
            if (!deleted) selection.deleteFromDocument();
          }
        } catch (err) { /* the browser's copy or cut stands */ }
      };
      callFn(nativeAddEventListener, o, 'copy', onCopyCut);
      callFn(nativeAddEventListener, o, 'cut', onCopyCut);
      /* Paste and drop insertion, judged at beforeinput after
       * the page's own handlers: markup carrying an absolute or
       * protocol-relative address is inserted in proxied form
       * instead (the section above), and everything else - a
       * file, plain text, markup with no such address, a
       * textarea or input (text only), an insertion the page
       * already claimed - stands native. */
      callFn(nativeAddEventListener, o, 'beforeinput', function (ev) {
        var dt;
        var target;
        try {
          if (eventDefaultPrevented(ev)) return;
          var inputType = nativeInputType
            ? callFn(nativeInputType, ev) : ev.inputType;
          if (inputType !== 'insertFromPaste' &&
              inputType !== 'insertFromDrop') return;
          dt = nativeInputDataTransfer
            ? callFn(nativeInputDataTransfer, ev) : ev.dataTransfer;
          if (!dt) return;
          var types = dataTransferTypes(dt);
          if (types && indexOfOf(types, 'Files') !== -1) return;
          var path = nativeEventComposedPath
            ? callFn(nativeEventComposedPath, ev) : null;
          target = path && path[0] ? path[0]
            : (nativeEventTarget
              ? callFn(nativeEventTarget, ev) : ev.target);
        } catch (err) {
          /* Unreadable through the native accessors: the
           * insertion is refused whole, as a rewriting failure
           * refuses it below, rather than place markup the
           * judgement never saw. The price is the paste or
           * drop itself. */
          preventEventDefault(ev);
          return;
        }
        try {
          if (target && (localNameOf(target) === 'textarea' ||
              localNameOf(target) === 'input')) return;
          if (target && nodeTypeOf(target) === 1 &&
              !(nativeIsContentEditable &&
                callFn(nativeIsContentEditable, target)) &&
              (nativeDesignMode
                ? callFn(nativeDesignMode, patchDocument)
                : patchDocument.designMode) !== 'on') return;
        } catch (err) {
          preventEventDefault(ev);
          return;
        }
        var html;
        try {
          html = dataTransferGetData(dt, 'text/html') || '';
        } catch (err) {
          preventEventDefault(ev);
          return;
        }
        if (!html) return;
        seedInsertedFrameNames(html);
        try {
          var rewritten = rewrittenInsertHtml(html, true, false);
          if (rewritten === null) {
            if (nativeGetAttr && nativeAttrNames) return;
            /* Without the native attribute access the raw form
             * cannot be serialised, and inserting the markup as
             * it stands would load its addresses directly: the
             * plain text stands instead, and where no plain
             * text stands either nothing is inserted. */
            var plain = dataTransferGetData(dt, 'text/plain') || '';
            preventEventDefault(ev);
            if (plain) nativeExec('insertText', false, plain);
            return;
          }
          preventEventDefault(ev);
          nativeExec('insertHTML', false, rewritten);
        } catch (err) {
          /* Rewriting failed: the native insertion would place
           * the markup's addresses as written, so nothing is
           * inserted. The price is the paste or drop itself. */
          preventEventDefault(ev);
        }
      });
      /* A file dropped on the page where no page handler took it
       * would navigate the frame to the file, which Yoroxy
       * cannot open; the drop is refused and named instead. A
       * page handler that prevented the default (an upload zone)
       * keeps its drop, and only a real drag is announced. */
      var fileDrag = function (ev) {
        var dt = nativeDragDataTransfer
          ? callFn(nativeDragDataTransfer, ev) : ev.dataTransfer;
        if (!dt) return null;
        var types = dataTransferTypes(dt);
        return types && indexOfOf(types, 'Files') !== -1 ? dt : null;
      };
      callFn(nativeAddEventListener, o, 'dragover', function (ev) {
        var dt;
        try {
          if (eventDefaultPrevented(ev)) return;
          dt = fileDrag(ev);
        } catch (err) {
          /* Unreadable: not preventing the dragover leaves the
           * drop unallowed, so nothing navigates. */
          return;
        }
        if (!dt) return;
        preventEventDefault(ev);
        try {
          if (nativeDataTransferDropEffect &&
              nativeDataTransferDropEffect.set) {
            callFn(nativeDataTransferDropEffect.set, dt, 'copy');
          } else {
            dt.dropEffect = 'copy';
          }
        } catch (err) { /* the drop handler still refuses it */ }
      });
      callFn(nativeAddEventListener, o, 'drop', function (ev) {
        var dt;
        try {
          if (eventDefaultPrevented(ev)) return;
          dt = fileDrag(ev);
        } catch (err) {
          /* Unreadable: the drop is refused rather than let a
           * file the judgement never saw navigate the frame. */
          preventEventDefault(ev);
          return;
        }
        if (!dt) return;
        preventEventDefault(ev);
        var trusted = nativeEventIsTrusted
          ? callFn(nativeEventIsTrusted, ev) : ev.isTrusted;
        if (trusted) notifyShell('file-drop-blocked');
      });
    });

    /* execCommand: copy and cut are reported to the shell as a
     * clipboard write, and the three commands that place an
     * address in the document - insertHTML, insertImage and
     * createLink - are put in proxied form first (the paste and
     * drop section above), as innerHTML would leave them. Every
     * other command stands native. Without the native attribute
     * access the proxied form cannot be serialised or written,
     * and the native command would place the address as given:
     * a command carrying such an address is refused instead, as
     * a paste without that access falls back to plain text.
     * The command and the value are converted once, here, and
     * only the converted strings are judged and handed on: a
     * command answering 'bold' to the judging and
     * 'insertHTML' to the native call, or a value that is no
     * string until the native conversion makes it one, would
     * otherwise place its address as written. */
    install(function () {
      var proto = o.Document && o.Document.prototype;
      if (!proto || typeof proto.execCommand !== 'function') return;
      var nativeExecCommand = proto.execCommand;
      nativeExecCommandFn = nativeExecCommand;
      installWrapper(proto, 'execCommand', function (command, showUI, value) {
        var name;
        var executed = false;
        var executedResult = false;
        if (typeof command === 'symbol') {
          return applyFn(nativeExecCommand, this, arguments);
        }
        var commandText = judgedString(command);
        var valueText = arguments.length < 3
          ? undefined : judgedString(value);
        try {
          name = typeof commandText === 'string'
            ? stringToLowerCase(commandText) : null;
          if (name === 'inserthtml' && typeof valueText === 'string') {
            value = valueText;
            seedInsertedFrameNames(value);
            var rewritten = rewrittenInsertHtml(value, false, true);
            if (rewritten !== null) {
              executed = true;
              executedResult = callFn(nativeExecCommand, this, commandText, showUI, rewritten);
              syncFrameAccessors();
              return executedResult;
            }
            if ((!nativeGetAttr || !nativeAttrNames) && value) {
              var judged = createElement('template');
              judged.innerHTML = value;
              if (insertNamesPermissionElement(value) ||
                  insertNeedsRewrite(judged.content, true)) {
                return false;
              }
            }
          } else if (name === 'insertimage' &&
              typeof valueText === 'string' && valueText) {
            value = valueText;
            if (!nativeGetAttr || !nativeAttrNames) {
              if (insertUrlKind(value) ||
                  insertEncodedWhole('src', value)) return false;
            } else {
              /* Through insertHTML, so the image stands as an
               * innerHTML image stands, stash original included,
               * rather than with a proxied src the page reads back
               * as its own. */
              var tpl = createElement('template');
              tpl.innerHTML = '<img src="' +
                insertEscapeAttr(value) + '">';
              insertScrub(tpl.content, false);
              executed = true;
              executedResult = callFn(nativeExecCommand, this, 'insertHTML', showUI,
                insertSerializeChildren(tpl.content));
              return executedResult;
            }
          } else if (name === 'createlink' &&
              typeof valueText === 'string' &&
              insertUrlKind(valueText) === 'absolute') {
            value = valueText;
            if (!nativeGetAttr || !nativeSetAttr) return false;
            /* The link is created naming the proxied form, as
             * an inserted link stands, and the original is
             * stashed on it after: created naming the real
             * address and scrubbed after, a failure in the
             * scrubbing left the plain address standing in the
             * document. An address with no proxied form is
             * refused, as a command without the native
             * attribute access is. */
            var abs = toAbsolute(value);
            if (!abs) return false;
            var proxied = proxiedTarget(abs);
            executed = true;
            var linked = callFn(nativeExecCommand, this,
              commandText, showUI, proxied);
            executedResult = linked;
            if (linked && nativeSetAttr) {
              var selection = nativeGetSelection
                ? callFn(nativeGetSelection, o) : null;
              var scope = selection && nativeRangeCount &&
                  callFn(nativeRangeCount, selection)
                ? callFn(nativeCommonAncestor, callFn(nativeGetRangeAt, selection, 0))
                : null;
              while (scope && nodeTypeOf(scope) !== 1) {
                scope = callFn(nativeParentNode, scope);
              }
              var links = scope && nodeTypeOf(scope) === 1
                ? callFn(arraySlice, queryAll(scope, 'a'))
                : [];
              if (scope && localNameOf(scope) === 'a') {
                pushItem(links, scope);
              }
              for (var i = 0; i < links.length; i++) {
                var raw = nativeGetAttr
                  ? nativeGetAttr(links[i], 'href') : null;
                if (raw === proxied) {
                  nativeSetAttr(links[i], 'scramjet-attr-href',
                    stashEncode(value));
                }
              }
            }
            return linked;
          }
        } catch (err) {
          /* A command that places an address - insertHTML,
           * insertImage, createLink - never falls through to
           * the native command on a rewriting failure: the
           * native run would place the address as given and
           * load it directly. It answers false instead, the
           * price being that command. A native run already
           * made is not made again. Every other command keeps
           * its native fallthrough below. */
          if (executed) return executedResult;
          if (name === 'inserthtml' || name === 'insertimage' ||
              name === 'createlink') {
            return false;
          }
        }
        var result = arguments.length < 2
          ? callFn(nativeExecCommand, this, commandText)
          : arguments.length < 3
            ? callFn(nativeExecCommand, this, commandText, showUI)
            : callFn(nativeExecCommand, this, commandText, showUI,
                valueText);
        if (name === 'inserthtml' || name === 'paste') {
          syncFrameAccessors();
        }
        if (result && (name === 'copy' || name === 'cut')) {
          notifyShell('clipboard-write');
        }
        return result;
      });
    });

    /* ---- ping ------------------------------------------------------------ */
    /*
     * A link's ping attribute is taken off the element by the
     * vendor attribute table, synchronously on every path that
     * sets it - the parsed document, innerHTML, setAttribute and
     * its kin, the ping property - with the original kept encoded
     * in its scramjet-attr-ping stash, so the browser never POSTs
     * it to the real address itself on click and the page reading
     * the attribute back gets its own value. The patch sends the
     * ping through the proxy instead (sendPings, reading the
     * stash back through getAttribute).
     *
     * takePing is the backstop for a ping attribute standing in
     * plain form anyway, however it arrived: onLinkCapture runs
     * it in the capture phase, before the activation can read the
     * attribute, and the value moves here for sendPings. A ping
     * standing only as its stash is left alone.
     */
    var pingValues = new NativeWeakMap();
    function takePing(el) {
      try {
        var ping = nativeGetAttr
          ? nativeGetAttr(el, 'ping') : callFn(getAttr, el, 'ping');
        if (ping) {
          stateSet(pingValues, el, ping);
          callFn(removeAttr, el, 'ping');
        }
      } catch (err) { /* ignore */ }
    }

    /* ---- unrewritten URL attributes -------------------------------------- */
    /*
     * background, cite, longdesc, the html manifest attribute and
     * an install element's installurl / manifestid
     * are rewritten with the document (the vendor attribute table),
     * so a background is never fetched as written while parsing.
     * usemap, a meta URL address (og:image, og:url and kin, the
     * msapplication whole-address forms included), an applet
     * code / object, a menuitem icon, a math altimg, a head /
     * link profile, an img vrml, a datasrc, the src of an
     * inert portal / webview /
     * browser / layer / ilayer element, a webview preload and
     * the value of an applet or object param naming a load
     * address are not: an absolute address in one sits plain
     * in the document, in a load position's name whether or not
     * the browser still loads from it. Each
     * is put in proxied form here (the table's own already stand
     * in proxied form under this frame's prefix, and are skipped),
     * with the original kept encoded in its scramjet-attr-*
     * counterpart, so the page reading the attribute back gets its
     * own value (the vendor patch in scramjet.js decodes it) while
     * the document and any fetch carry only the proxied form. A
     * value naming its own host, protocol-relative and
     * backslash forms included, is scrubbed; a relative value
     * names no origin and is left alone. Open shadow trees are scrubbed and watched with the
     * document; a closed shadow tree cannot be reached. base href
     * is not touched: it is what relative addresses resolve
     * against.
     */
    install(function () {
      var ATTRS = ['background', 'cite', 'longdesc', 'usemap', 'manifest',
        'installurl', 'manifestid',
        'code', 'object', 'icon', 'altimg', 'profile', 'vrml',
        'datasrc'];
      function scrubAttr(el, name) {
        try {
          /* The raw value, through the native: getAttribute answers
           * the stashed original for a scrubbed attribute, so a
           * plain value written over a scrubbed one (a meta content
           * or usemap set after the first scrub) would read as the
           * old original and stand plain. A raw value already in
           * proxied form under this frame's prefix is the table's
           * or this scrub's own work and is left alone. */
          var value = nativeGetAttr
            ? nativeGetAttr(el, name) : callFn(getAttr, el, name);
          /* Judged by the URL parser, as the insertion gate
           * judges (insertUrlKind): a backslash, C0-led or
           * tab-split address resolves to the real host in
           * the browser and is scrubbed like the plain form. */
          if (!value || insertUrlKind(value) !== 'absolute') return;
          var real = toAbsolute(value);
          if (!real) return;
          if (framePrefix) {
            try {
              var parsed = new NativeURL(real);
              if (indexOfOf(parsed.pathname, framePrefix) === 0 &&
                  parsed.origin === getLocation(o).origin) {
                return;
              }
            } catch (err) { /* toAbsolute already parsed it */ }
          }
          /* Without the native setter the plain value must not
           * stand either: the element's own setAttribute writes
           * the same pair. */
          var write = nativeSetAttr || function (target, attr, v) {
            callFn(setAttr, target, attr, v);
          };
          /* The proxied form stands first, the stash after: a
           * failure between the writes leaves the proxied form
           * standing - its readback the price - never the plain
           * address in a load position. Both values are computed
           * before either write. */
          var proxied = proxiedTarget(real);
          var stash = stashEncode(value);
          write(el, name, proxied);
          write(el, 'scramjet-attr-' + name, stash);
        } catch (err) { /* ignore */ }
      }
      function scrubMeta(el) {
        try {
          scrubAttr(el, 'content');
        } catch (err) { /* ignore */ }
      }
      /* Two property setters the vendor table leaves standing
       * plain where their attribute forms stand rewritten: an
       * SVG link's ping and an image's lowsrc. The ping is
       * live - the browser POSTs it to the address as written
       * when the link is clicked - so it is taken off the
       * element at once, in the vendor's own form for an HTML
       * link (the attribute removed, the original in its
       * scramjet-attr-ping stash, sendPings reading it back
       * through getAttribute), instead of standing plain
       * until the click capture takes it. A lowsrc loads
       * nothing in a current browser, but it stands in a load
       * position's name like the attributes above, so an
       * absolute address in it is scrubbed at once the same
       * way. Both getters answer the attribute as
       * getAttribute answers it - the page's own value, the
       * stash decoded - as an HTML link's ping and an image's
       * longDesc already read. A value the scrub leaves
       * standing (empty, relative) clears any stash an
       * earlier value left, so the readback is the value as
       * written, never the earlier one. */
      /* Removing through the native, not the page's
       * removeAttribute: the vendor trap on removing a
       * rewritten attribute takes its stash off with it,
       * which would undo the stash written just before. */
      function removeRawAttr(el, name) {
        if (nativeRemoveAttr) nativeRemoveAttr(el, name);
        else callFn(removeAttr, el, name);
      }
      function hookUrlProperty(ctorName, prop, attr, settle) {
        var ctor = o[ctorName];
        var proto = ctor && ctor.prototype;
        if (!proto) return;
        var desc = objectGetOwnPropertyDescriptor(proto, prop);
        if (!desc || typeof desc.get !== 'function' ||
            typeof desc.set !== 'function' ||
            !desc.configurable) return;
        var nativeSet = desc.set;
        try {
          objectDefineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get: facadeFunction(function () {
              if (!isInstance(this, ctor)) {
                throw new NativeTypeError('Illegal invocation');
              }
              return callFn(getAttr, this, attr) || '';
            }, 'get ' + prop),
            set: facadeFunction(function (value) {
              if (!isInstance(this, ctor)) {
                throw new NativeTypeError('Illegal invocation');
              }
              callFn(nativeSet, this, value);
              settle(this);
            }, 'set ' + prop)
          });
        } catch (err) { /* the plain form stands until the click */ }
      }
      hookUrlProperty('SVGAElement', 'ping', 'ping', function (el) {
        try {
          var value = nativeGetAttr
            ? nativeGetAttr(el, 'ping') : callFn(getAttr, el, 'ping');
          var write = nativeSetAttr || function (target, name, v) {
            callFn(setAttr, target, name, v);
          };
          if (!value) {
            removeRawAttr(el, 'scramjet-attr-ping');
            return;
          }
          /* The stash stands first, the attribute off after:
           * a failure between the writes leaves the ping
           * readable for sendPings, and the click capture's
           * takePing still takes a plain attribute off before
           * the browser can POST it. */
          write(el, 'scramjet-attr-ping', stashEncode(value));
          removeRawAttr(el, 'ping');
          stateDelete(pingValues, el);
        } catch (err) { /* takePing at the click stands */ }
      });
      hookUrlProperty('HTMLImageElement', 'lowsrc', 'lowsrc',
        function (el) {
          try {
            var value = nativeGetAttr
              ? nativeGetAttr(el, 'lowsrc')
              : callFn(getAttr, el, 'lowsrc');
            if (!value || insertUrlKind(value) !== 'absolute') {
              removeRawAttr(el, 'scramjet-attr-lowsrc');
              return;
            }
            scrubAttr(el, 'lowsrc');
          } catch (err) { /* ignore */ }
        });
      /* An SVGAnimatedString whose attribute is no address -
       * an element's className, a link's target - stands
       * behind the same vendor baseVal setter an href stands
       * behind, so a URL-shaped class or target written
       * through baseVal was rewritten into proxied form in
       * the attribute itself, where a stylesheet or a target
       * lookup then read the proxied text. The two getters
       * are facaded here: each answers the native animated
       * string object itself, identity and instanceof and
       * the native animVal standing as they did, with an own
       * baseVal accessor on it whose setter writes the
       * attribute as written and whose getter reads it back
       * live, attribute changes included. The price is that
       * own accessor, standing where a native animated
       * string carries none; a page deleting it (it is
       * configurable, as the native descriptor is) meets the
       * facade again on the next className or target read,
       * which re-stands it. An href's baseVal is not touched
       * and stands rewritten and read back real as before. */
      function hookAnimatedString(ctorName, prop, attr) {
        var ctor = o[ctorName];
        var proto = ctor && ctor.prototype;
        if (!proto) return;
        var desc = objectGetOwnPropertyDescriptor(proto, prop);
        if (!desc || typeof desc.get !== 'function' ||
            desc.set || !desc.configurable) return;
        var nativeGet = desc.get;
        try {
          objectDefineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get: facadeFunction(function () {
              if (!isInstance(this, ctor)) {
                throw new NativeTypeError('Illegal invocation');
              }
              var animated = callFn(nativeGet, this);
              var el = this;
              try {
                if (animated &&
                    !objectGetOwnPropertyDescriptor(animated,
                      'baseVal')) {
                  objectDefineProperty(animated, 'baseVal', {
                    configurable: true,
                    enumerable: true,
                    get: facadeFunction(function () {
                      if (this !== animated) {
                        throw new NativeTypeError(
                          'Illegal invocation');
                      }
                      var value = nativeGetAttr
                        ? nativeGetAttr(el, attr)
                        : callFn(getAttr, el, attr);
                      return value || '';
                    }, 'get baseVal'),
                    set: facadeFunction(function (value) {
                      if (this !== animated) {
                        throw new NativeTypeError(
                          'Illegal invocation');
                      }
                      var text = NativeString(value);
                      if (nativeSetAttr) {
                        nativeSetAttr(el, attr, text);
                      } else {
                        callFn(setAttr, el, attr, text);
                      }
                    }, 'set baseVal')
                  });
                }
              } catch (err) { /* the native object stands */ }
              return animated;
            }, 'get ' + prop)
          });
        } catch (err) { /* the vendor form stands */ }
      }
      hookAnimatedString('SVGElement', 'className', 'class');
      hookAnimatedString('SVGAElement', 'target', 'target');
      /* The element-specific forms: src is a load position
       * only on these inert elements here (a live element's
       * src stands rewritten by the table), preload only on
       * a webview, and a param value only where the param
       * stands in an applet or an object under a load
       * address's name, or under valuetype=ref, where the
       * value is an address whatever its name. A param value
       * under any other name is the applet's or object's own
       * data and stands as written. */
      var INERT_SRC_ELEMENTS = {
        portal: true, webview: true, browser: true,
        layer: true, ilayer: true
      };
      var PARAM_LOAD_NAMES = {
        code: true, codebase: true, archive: true,
        object: true, movie: true, src: true, url: true,
        href: true, data: true
      };
      function scrubInert(el) {
        try {
          var local = localNameOf(el);
          if (INERT_SRC_ELEMENTS[local] &&
              callFn(hasAttr, el, 'src')) {
            scrubAttr(el, 'src');
          }
          if (local === 'webview' &&
              callFn(hasAttr, el, 'preload')) {
            scrubAttr(el, 'preload');
          }
          var parent = local === 'param' ? parentElementOf(el) : null;
          if (parent &&
              (localNameOf(parent) === 'applet' ||
               localNameOf(parent) === 'object')) {
            var paramName = callFn(getAttr, el, 'name');
            var valueType = callFn(getAttr, el, 'valuetype');
            if (((paramName &&
                  PARAM_LOAD_NAMES[stringToLowerCase(paramName)]) ||
                 (valueType &&
                  stringToLowerCase(valueType) === 'ref')) &&
                callFn(hasAttr, el, 'value')) {
              scrubAttr(el, 'value');
            }
          }
        } catch (err) { /* ignore */ }
      }
      var observer = null;
      var watchedRoots = new NativeWeakSet();
      function watch(root) {
        if (!observer || !root || stateHas(watchedRoots, root)) return;
        stateAdd(watchedRoots, root);
        try {
          observer.observe(root, {
            childList: true, subtree: true,
            attributes: true,
            attributeFilter: listConcat(ATTRS, ['content', 'property', 'name', 'itemprop',
               'src', 'preload', 'value', 'valuetype'])
          });
        } catch (err) { /* the scan stands */ }
      }
      function scrubTree(root) {
        if (!root || nodeTypeOf(root) !== 1) return;
        listForEach(ATTRS, function (name) {
          if (callFn(hasAttr, root, name)) scrubAttr(root, name);
        });
        if (localNameOf(root) === 'meta') scrubMeta(root);
        scrubInert(root);
        var rootShadow = getShadowRoot(root);
        if (rootShadow) {
          watch(rootShadow);
          scrubChildren(rootShadow);
        }
        if (!firstElementChildOf(root)) return;
        /* One scan for every element: a bulk insertion is reported
         * node by node, and each added node pays this scan. Every
         * element is visited, not only attribute carriers, so an
         * open shadow host is found and its tree scrubbed. A node
         * with no element children has no descendant to visit; it
         * was judged above itself. */
        var els = queryAll(root, '*');
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          listForEach(ATTRS, function (name) {
            if (callFn(hasAttr, el, name)) scrubAttr(el, name);
          });
          if (localNameOf(el) === 'meta') scrubMeta(el);
          scrubInert(el);
          var elShadow = getShadowRoot(el);
          if (elShadow) {
            watch(elShadow);
            scrubChildren(elShadow);
          }
        }
      }
      function scrubChildren(root) {
        var kids = childNodesOf(root) || [];
        for (var i = 0; i < kids.length; i++) {
          scrubTree(kids[i]);
        }
      }
      try {
        observer = new NativeMutationObserver(function (records) {
          /* As the meta refresh observer: one record's failure
           * does not skip the rest of the batch, and the first
           * failure is rethrown once it stands processed. */
          var failure = null;
          listForEach(records, function (record) {
            try {
              if (record.type === 'attributes') {
                /* content / name / property / itemprop are scrubbed
                 * only on a meta element, where they name the media
                 * address; the same attributes on any other element
                 * are the page's own data and stand. */
                if (localNameOf(record.target) === 'meta' &&
                    indexOfOf(['content', 'property', 'name', 'itemprop'], record.attributeName) !== -1) {
                  scrubMeta(record.target);
                } else if (indexOfOf(ATTRS, record.attributeName) !== -1) {
                  scrubAttr(record.target, record.attributeName);
                }
                if (indexOfOf(['src', 'preload', 'value', 'name', 'valuetype'], record.attributeName) !== -1) {
                  scrubInert(record.target);
                }
                return;
              }
              listForEach(record.addedNodes, scrubTree);
            } catch (err) {
              if (!failure) failure = err;
            }
          });
          if (failure) throw failure;
        });
        watch(patchDocument);
      } catch (err) { /* no observer: the scan stands */ }
      var scan = function () {
        try {
          var scrubRoot = documentElementOf();
          if (scrubRoot) scrubTree(scrubRoot);
        } catch (err) { /* ignore */ }
      };
      scan();
      if (documentReadyState() === 'loading') {
        callFn(nativeAddEventListener, patchDocument, 'DOMContentLoaded', scan);
      }
    });

    /* ---- xml-stylesheet processing instruction --------------------------- */
    /*
     * A stylesheet instruction in markup or a DOMParser tree
     * stands rewritten by the vendor rewriting, an XSLT type
     * taken off instead. A script-made one is not markup:
     * createProcessingInstruction, and a later data /
     * nodeValue / textContent assignment or appendData and
     * its kin on a standing instruction, put the href as
     * written in the document, and the browser fetches it
     * directly on insertion or mutation, a relative href
     * resolving against the app origin. Each route that
     * makes or mutates the data therefore judges it first,
     * in the vendor form: an XSLT type's href comes off (the
     * browser fetches a sheet's xsl:include and document()
     * itself, outside the service worker), and any other
     * href naming an http(s) address stands in proxied form,
     * an address already in that form standing as it is.
     * The price is the readback: pi.data names the proxied
     * form, as a DOMParser instruction's already does, and
     * an XSLT instruction stands without its href instead of
     * coming off the tree as a parsed one does - the page
     * holds the node it made, and reinserting it loads
     * nothing. The pseudo-attribute form judged is the
     * vendor's quoted href: an unquoted or upper-case HREF
     * loads nothing. A target other than xml-stylesheet,
     * and every other CharacterData node, stands as written,
     * so an ordinary text mutation pays only the node-type
     * check. A stylesheet instruction a script holds always
     * stands judged, whichever document it is inserted into;
     * a parsed one stands judged by the rewriting.
     */
    install(function () {
      var XSLT_TYPE = /(?:^|\s)type\s*=\s*(["'])\s*(?:text\/xsl|application\/xslt\+xml)\s*(?:;[^"']*)?\1/i;
      var HREF = /(\bhref\s*=\s*)(["'])([^"']*)\2/;
      function judgeData(data) {
        if (regexpTest(XSLT_TYPE, data)) return stringReplace(data, HREF, '');
        return stringReplace(data, HREF, function (whole, head, quote, href) {
          var real = toAbsolute(href);
          if (!real) return whole;
          if (framePrefix) {
            try {
              var parsed = new NativeURL(real);
              if (indexOfOf(parsed.pathname, framePrefix) === 0 &&
                  parsed.origin === getLocation(o).origin) {
                return whole;
              }
            } catch (err) { /* toAbsolute already parsed it */ }
          }
          return head + quote + proxiedTarget(real) + quote;
        });
      }
      /* The string a native call would read, converted once
       * here and handed on in that form, or null where the
       * native conversion itself refuses (a Symbol), so the
       * native call still refuses it. */
      function stringForm(value) {
        if (typeof value === 'string') return value;
        if (typeof value === 'symbol') return null;
        return NativeString(value);
      }
      var nodeProto = o.Node && o.Node.prototype;
      var charProto = o.CharacterData && o.CharacterData.prototype;
      var piProto = o.ProcessingInstruction &&
        o.ProcessingInstruction.prototype;
      function descriptorGet(proto, key) {
        if (!proto) return null;
        try {
          var desc = objectGetOwnPropertyDescriptor(proto, key);
          return desc && typeof desc.get === 'function'
            ? desc.get : null;
        } catch (err) { return null; }
      }
      /* Judged through the native getters, so an own
       * nodeType / target a script stands on the node does
       * not take the instruction out of the judging. */
      var nodeTypeGet = descriptorGet(nodeProto, 'nodeType');
      var targetGet = descriptorGet(piProto, 'target');
      function isStylesheetPi(node) {
        try {
          return !!node && !!nodeTypeGet && !!targetGet &&
            callFn(nodeTypeGet, node) === 7 &&
            callFn(targetGet, node) === 'xml-stylesheet';
        } catch (err) { return false; }
      }
      var dataDesc = charProto &&
        objectGetOwnPropertyDescriptor(charProto, 'data');
      var dataGet = dataDesc && typeof dataDesc.get === 'function'
        ? dataDesc.get : null;
      var dataSet = dataDesc && typeof dataDesc.set === 'function'
        ? dataDesc.set : null;
      function currentData(node) {
        return dataGet ? callFn(dataGet, node) : node.data;
      }
      function setJudged(node, data) {
        if (dataSet) callFn(dataSet, node, data);
        else node.data = data;
      }
      var docProto = o.Document && o.Document.prototype;
      var nativeCreate = docProto &&
        docProto.createProcessingInstruction;
      if (typeof nativeCreate === 'function') {
        installWrapper(docProto, 'createProcessingInstruction',
          function (target, data) {
            if (arguments.length < 2) {
              return applyFn(nativeCreate, this, arguments);
            }
            /* Converted once, and only the converted strings
             * handed on: a target answering another name to
             * the judging and 'xml-stylesheet' to the native
             * call would stand with its href as written. */
            var targetText = stringForm(target);
            if (targetText === null) {
              return applyFn(nativeCreate, this, arguments);
            }
            var text = stringForm(data);
            if (targetText !== 'xml-stylesheet' || text === null) {
              return callFn(nativeCreate, this, targetText,
                text === null ? data : text);
            }
            return callFn(nativeCreate, this, 'xml-stylesheet', judgeData(text));
          }, nativeCreate);
      }
      function wrapSetter(proto, key) {
        if (!proto) return;
        var desc;
        try {
          desc = objectGetOwnPropertyDescriptor(proto, key);
        } catch (err) { return; }
        if (!desc || typeof desc.set !== 'function' ||
            !desc.configurable) return;
        var nativeSet = desc.set;
        try {
          objectDefineProperty(proto, key, {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: facadeFunction(function (value) {
              if (!isStylesheetPi(this) || value === null) {
                callFn(nativeSet, this, value);
                return;
              }
              var text = stringForm(value);
              if (text === null) {
                callFn(nativeSet, this, value);
                return;
              }
              callFn(nativeSet, this, judgeData(text));
            }, 'set ' + key)
          });
        } catch (err) { /* the native setter stands */ }
      }
      wrapSetter(charProto, 'data');
      wrapSetter(nodeProto, 'nodeValue');
      wrapSetter(nodeProto, 'textContent');
      /* The CharacterData mutation methods build the data a
       * piece at a time, and the browser fetches the href
       * the completed data names, so the completed data is
       * judged here and only a judged form is set. A result
       * the judging leaves alone goes through the native
       * method in its converted form; an offset past the
       * data goes to the native call in that same converted
       * form, which refuses it - the original arguments
       * handed back would convert a second time, an offset
       * then in range and a text then naming the real
       * address, and stand unjudged. */
      function mutate(node, result, nativeCall) {
        var judged = judgeData(result);
        if (judged === result) nativeCall();
        else setJudged(node, judged);
      }
      function wrapDataMethod(key, argCount, build) {
        var nativeFn = charProto && charProto[key];
        if (typeof nativeFn !== 'function') return;
        installWrapper(charProto, key, function () {
          if (!isStylesheetPi(this) ||
              arguments.length < argCount) {
            return applyFn(nativeFn, this, arguments);
          }
          var built = build(this, arguments);
          if (built.result === null) {
            return applyFn(nativeFn, this, built.args);
          }
          var node = this;
          mutate(node, built.result, function () {
            applyFn(nativeFn, node, built.args);
          });
          return undefined;
        }, nativeFn);
      }
      wrapDataMethod('appendData', 1, function (node, args) {
        var text = stringForm(args[0]);
        if (text === null) return { result: null, args: [args[0]] };
        return { result: currentData(node) + text, args: [text] };
      });
      wrapDataMethod('insertData', 2, function (node, args) {
        var at = args[0] >>> 0;
        var text = stringForm(args[1]);
        var current = currentData(node);
        if (text === null || at > current.length) {
          return { result: null,
            args: [at, text === null ? args[1] : text] };
        }
        return {
          result: sliceOf(current, 0, at) + text +
            sliceOf(current, at),
          args: [at, text]
        };
      });
      wrapDataMethod('deleteData', 2, function (node, args) {
        var at = args[0] >>> 0;
        var span = args[1] >>> 0;
        var current = currentData(node);
        if (at > current.length) {
          return { result: null, args: [at, span] };
        }
        return {
          result: sliceOf(current, 0, at) +
            sliceOf(current, at + span),
          args: [at, span]
        };
      });
      wrapDataMethod('replaceData', 3, function (node, args) {
        var at = args[0] >>> 0;
        var span = args[1] >>> 0;
        var text = stringForm(args[2]);
        var current = currentData(node);
        if (text === null || at > current.length) {
          return { result: null,
            args: [at, span, text === null ? args[2] : text] };
        }
        return {
          result: sliceOf(current, 0, at) + text +
            sliceOf(current, at + span),
          args: [at, span, text]
        };
      });
    });

    /* ---- meta Content-Security-Policy ------------------------------------ */
    /*
     * A site's own CSP does not bind its proxied document: the
     * header policy is dropped and a meta policy in markup is
     * taken off by the rewriting, the innerHTML, template and
     * DOMParser forms included. A meta built by script is not
     * markup. Placing one in the head with http-equiv naming
     * content-security-policy - the value a browser reads,
     * ASCII case-insensitively and unpadded - and a content
     * policy makes the browser enforce that policy on this
     * document from that moment, judged against the app origin,
     * as does setting http-equiv or content on a meta already
     * in the head; taking the element out afterwards does not
     * lift it, so an observer removing it is too late. The
     * attribute therefore never stands on an XHTML meta: each
     * route that sets it takes it off instead, synchronously,
     * before a policy can be read from it, and a meta standing
     * in a DOMParser XML tree - the one parsed form the
     * rewriting leaves it on - has it taken off before the
     * parsed document is handed back. The element and its
     * content stand as written. A padded value, a meta in
     * another namespace, an http-equiv in a namespace or in
     * the upper-case form an XML document keeps, and the same
     * attribute on another element name no policy a browser
     * enforces and stand as written.
     */
    install(function () {
      var element = o.Element && o.Element.prototype;
      if (!element) return;
      function isMeta(el) {
        return !!el && nodeTypeOf(el) === 1 &&
          localNameOf(el) === 'meta' &&
          namespaceOf(el) === 'http://www.w3.org/1999/xhtml';
      }
      /* The name as the element's document stores it: an HTML
       * document lower-cases an attribute name, an XML one
       * keeps it, and only the stored http-equiv is read. */
      function isEquivName(el, name) {
        var doc = ownerDocumentOf(el);
        if (doc && contentTypeOf(doc) === 'text/html') {
          return stringToLowerCase(name) === 'http-equiv';
        }
        return name === 'http-equiv';
      }
      function isCspValue(value) {
        return stringToLowerCase(value) === 'content-security-policy';
      }
      /* The string a native call would read, converted once
       * here and handed on in that form, or null where the
       * native conversion itself refuses (a Symbol), so the
       * native call still refuses it. */
      function asString(value) {
        if (typeof value === 'string') return value;
        if (typeof value === 'symbol') return null;
        return NativeString(value);
      }
      function takeOff(el) {
        if (nativeRemoveAttr) nativeRemoveAttr(el, 'http-equiv');
        else callFn(removeAttr, el, 'http-equiv');
      }
      var nativeSetAttribute = element.setAttribute;
      if (typeof nativeSetAttribute === 'function') {
        installWrapper(element, 'setAttribute',
          function (name, value) {
            if (!isMeta(this) || arguments.length < 2) {
              return applyFn(nativeSetAttribute, this, arguments);
            }
            /* Only the converted strings are handed on, in
             * every branch: the original arguments converted
             * a second time by the native call would let a
             * name answering another attribute to the judging
             * stand as http-equiv in the document. */
            var attrName = asString(name);
            if (attrName === null) {
              return applyFn(nativeSetAttribute, this, arguments);
            }
            var attrValue = asString(value);
            if (attrValue === null) {
              return callFn(nativeSetAttribute, this, attrName, value);
            }
            if (!isEquivName(this, attrName) ||
                !isCspValue(attrValue)) {
              return callFn(nativeSetAttribute, this, attrName, attrValue);
            }
            takeOff(this);
            return undefined;
          }, nativeSetAttribute);
      }
      var nativeSetAttributeNS = element.setAttributeNS;
      if (typeof nativeSetAttributeNS === 'function') {
        installWrapper(element, 'setAttributeNS',
          function (namespace, name, value) {
            if (!isMeta(this) || arguments.length < 3) {
              return applyFn(nativeSetAttributeNS, this, arguments);
            }
            /* As setAttribute above: the namespace, the name
             * and the value are each converted once, and only
             * the converted strings handed on. */
            var ns = namespace === null || namespace === undefined
              ? '' : asString(namespace);
            if (ns === null) {
              return applyFn(nativeSetAttributeNS, this, arguments);
            }
            var attrName = asString(name);
            if (attrName === null) {
              return callFn(nativeSetAttributeNS, this, ns, name, value);
            }
            var attrValue = asString(value);
            if (attrValue === null) {
              return callFn(nativeSetAttributeNS, this, ns, attrName, value);
            }
            if (ns !== '' || !isEquivName(this, attrName) ||
                !isCspValue(attrValue)) {
              return callFn(nativeSetAttributeNS, this, ns, attrName, attrValue);
            }
            takeOff(this);
            return undefined;
          }, nativeSetAttributeNS);
      }
      listForEach(['setAttributeNode', 'setAttributeNodeNS'], function (key) {
        var nativeFn = element[key];
        if (typeof nativeFn !== 'function') return;
        installWrapper(element, key, function (attr) {
          if (!isMeta(this) || !attr || nodeTypeOf(attr) !== 2 ||
              !nativeAttrName ||
              callFn(nativeAttrName, attr) !== 'http-equiv' ||
              !nativeAttrNamespace ||
              (callFn(nativeAttrNamespace, attr) !== null &&
               callFn(nativeAttrNamespace, attr) !== '') ||
              !nativeAttrValue ||
              !isCspValue(callFn(nativeAttrValue, attr)) ||
              (nativeOwnerElement &&
               callFn(nativeOwnerElement, attr) &&
               callFn(nativeOwnerElement, attr) !== this)) {
            return applyFn(nativeFn, this, arguments);
          }
          var previous = callFn(getAttrNode, this, 'http-equiv');
          takeOff(this);
          return previous;
        }, nativeFn);
      });
      var metaProto = o.HTMLMetaElement && o.HTMLMetaElement.prototype;
      var desc = metaProto &&
        objectGetOwnPropertyDescriptor(metaProto, 'httpEquiv');
      if (desc && typeof desc.set === 'function' && desc.configurable) {
        var nativeSet = desc.set;
        try {
          objectDefineProperty(metaProto, 'httpEquiv', {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: facadeFunction(function (value) {
              if (!isMeta(this)) {
                callFn(nativeSet, this, value);
                return;
              }
              var text = asString(value);
              if (text === null) {
                callFn(nativeSet, this, value);
                return;
              }
              if (!isCspValue(text)) {
                callFn(nativeSet, this, text);
                return;
              }
              takeOff(this);
            }, 'set httpEquiv')
          });
        } catch (err) { /* the native setter stands */ }
      }
      var parserProto = o.DOMParser && o.DOMParser.prototype;
      var nativeParse = parserProto && parserProto.parseFromString;
      if (typeof nativeParse === 'function') {
        installWrapper(parserProto, 'parseFromString', function () {
          var doc = applyFn(nativeParse, this, arguments);
          try {
            listForEach(insertElements(doc), function (el) {
              /* One element's failure does not leave a later
               * meta's policy standing on the parsed tree. */
              try {
                if (!isMeta(el)) return;
                var equiv = nativeGetAttr
                  ? nativeGetAttr(el, 'http-equiv')
                  : callFn(getAttr, el, 'http-equiv');
                if (typeof equiv === 'string' && isCspValue(equiv)) {
                  takeOff(el);
                }
              } catch (err) { /* the next element stands judged */ }
            });
          } catch (err) { /* the parsed document stands */ }
          return doc;
        }, nativeParse);
      }
    });

    /* ---- media session --------------------------------------------------- */
    /*
     * Media session artwork is fetched by the browser as written, like
     * a notification icon, outside the service worker: each image is
     * fetched through the proxy here and handed to the native
     * metadata as a data: address (browserImageUrl), same-origin,
     * cross-origin and relative alike. The native list is set at
     * once with the addresses that need no fetch (data: / blob:) and
     * set again, in the page's order, once the fetches land; a list
     * the page replaces in the meantime is not overwritten by the
     * older list's late arrivals. The page reads its own artwork
     * list back unchanged. A chapter's artwork
     * (chapterInfo[].artwork) stands the same way where the
     * browser carries chapterInfo at all; where it does not, the
     * member is the native constructor's to ignore, as before.
     * chapterInfo itself has no native setter in Chromium, so
     * there a chapter image that would need a fetch cannot land
     * in the constructed metadata once the fetch returns: it is
     * dropped at construction, and only an address that needs
     * no fetch (data: / this site's blob:) stands. Where a
     * setter stands, the fetched data: form is set as artwork's
     * is.
     */
    install(function () {
      var NativeMediaMetadata = o.MediaMetadata;
      if (typeof NativeMediaMetadata !== 'function') return;
      /* The native setters, captured before the prototype
       * artwork / chapterInfo setters stand wrapped below:
       * the constructor's own native writes go through these,
       * never through the wrapper, which would route them
       * back into the instance's shadow accessor. */
      var nativeSetters = {};
      listForEach(['title', 'artist', 'album', 'artwork',
        'chapterInfo'], function (key) {
        var desc = objectGetOwnPropertyDescriptor(
          NativeMediaMetadata.prototype, key);
        if (desc && desc.set) nativeSetters[key] = desc.set;
      });
      function MediaMetadata(init) {
        if (!new.target) {
          throw new NativeTypeError(
            "Failed to construct 'MediaMetadata': Please use the 'new' operator.");
        }
        var given = init && typeof init === 'object' ? init : {};
        var chapterDesc = objectGetOwnPropertyDescriptor(
          NativeMediaMetadata.prototype, 'chapterInfo');
        var chapterSupported = !!chapterDesc;
        var chapterSetter = !!(chapterDesc && chapterDesc.set);
        var nativeInit = {};
        listForEach(objectKeys(given), function (key) {
          if (key !== 'artwork' &&
              !(chapterSupported && key === 'chapterInfo')) {
            nativeInit[key] = given[key];
          }
        });
        var originalArtwork = arrayIsArray(given.artwork)
          ? given.artwork : null;
        var originalChapterInfo = chapterSupported &&
          arrayIsArray(given.chapterInfo) ? given.chapterInfo : null;
        if (chapterSupported && !chapterSetter &&
            originalChapterInfo) {
          var parts = chapterParts(originalChapterInfo);
          nativeInit.chapterInfo = parts.build(
            listMap(parts.perChapter, immediateSrcs));
        }
        var real = reflectConstruct(NativeMediaMetadata,
          [nativeInit],
          new.target === MediaMetadata
            ? NativeMediaMetadata : new.target);
        var nativeSet = function (key, value) {
          try {
            if (nativeSetters[key]) {
              callFn(nativeSetters[key], real, value);
            }
          } catch (err) { /* the shadow value stands */ }
        };
        function artworkEntries(list) {
          return listFilter((arrayIsArray(list) ? list : []), function (entry) {
              return entry && typeof entry === 'object' &&
                entry.src != null && entry.src !== '';
            });
        }
        function nativeArtwork(entries, srcs) {
          var list = [];
          listForEach(entries, function (entry, index) {
            if (!srcs[index]) return;
            var copy = {};
            listForEach(objectKeys(entry), function (key) {
              copy[key] = entry[key];
            });
            copy.src = srcs[index];
            pushItem(list, copy);
          });
          return list;
        }
        function immediateSrcs(entries) {
          return listMap(entries, function (entry) {
            var immediate = immediateBrowserImage(NativeString(entry.src));
            return immediate === undefined ? null : immediate;
          });
        }
        function fetchedSrcs(entries) {
          return promiseAll(listMap(entries, function (entry) {
            return browserImageUrl(entry.src);
          }));
        }
        function chapterParts(list) {
          var chapters = listFilter((list || []), function (chapter) {
            return chapter && typeof chapter === 'object';
          });
          var perChapter = listMap(chapters, function (chapter) {
            return artworkEntries(chapter.artwork);
          });
          return {
            perChapter: perChapter,
            build: function (srcsByChapter) {
              return listMap(chapters, function (chapter, index) {
                var copy = {};
                listForEach(objectKeys(chapter), function (key) {
                  if (key !== 'artwork') copy[key] = chapter[key];
                });
                copy.artwork = nativeArtwork(
                  perChapter[index], srcsByChapter[index]);
                return copy;
              });
            }
          };
        }
        var artworkGeneration = 0;
        var applyArtwork = function () {
          var generation = ++artworkGeneration;
          var entries = artworkEntries(originalArtwork);
          nativeSet('artwork',
            nativeArtwork(entries, immediateSrcs(entries)));
          promiseThen(fetchedSrcs(entries), function (srcs) {
            if (generation === artworkGeneration) {
              nativeSet('artwork', nativeArtwork(entries, srcs));
            }
          });
        };
        var chapterGeneration = 0;
        var applyChapterInfo = function () {
          if (!chapterSetter) return;
          var generation = ++chapterGeneration;
          var parts = chapterParts(originalChapterInfo);
          nativeSet('chapterInfo', parts.build(
            listMap(parts.perChapter, immediateSrcs)));
          promiseThen(promiseAll(listMap(parts.perChapter, fetchedSrcs)),
            function (srcsByChapter) {
              if (generation === chapterGeneration) {
                nativeSet('chapterInfo', parts.build(srcsByChapter));
              }
            });
        };
        listForEach(['title', 'artist', 'album'], function (key) {
          objectDefineProperty(real, key, {
            configurable: true, enumerable: true,
            get: function () { return nativeInit[key] || ''; },
            set: function (value) {
              nativeInit[key] = NativeString(value);
              nativeSet(key, nativeInit[key]);
            }
          });
        });
        var readArtwork = function (list) {
          return listMap((arrayIsArray(list) ? list : []), function (entry) {
              var copy = {};
              listForEach(objectKeys(entry || {}), function (key) {
                copy[key] = entry[key];
              });
              /* A browser answers artwork addresses resolved
               * against the document: a relative src reads back
               * absolute, a data: / blob: address as written. */
              copy.src = entry && entry.src != null
                ? (toAbsolute(entry.src) || NativeString(entry.src)) : '';
              copy.sizes = entry && entry.sizes != null
                ? NativeString(entry.sizes) : '';
              copy.type = entry && entry.type != null
                ? NativeString(entry.type) : '';
              return copy;
            });
        };
        objectDefineProperty(real, 'artwork', {
          configurable: true, enumerable: true,
          get: function () { return readArtwork(originalArtwork); },
          set: function (value) {
            originalArtwork = arrayIsArray(value) ? value : null;
            applyArtwork();
          }
        });
        if (chapterSupported) {
          var chapterProperty = {
            configurable: true, enumerable: true,
            get: function () {
              return listMap((originalChapterInfo || []), function (chapter) {
                  var copy = {};
                  listForEach(objectKeys(chapter || {}), function (key) {
                    if (key !== 'artwork') copy[key] = chapter[key];
                  });
                  if (copy.title === undefined) copy.title = '';
                  if (copy.startTime === undefined) copy.startTime = 0;
                  copy.artwork = readArtwork(
                    chapter && chapter.artwork);
                  return copy;
                });
            }
          };
          /* The shadow setter stands only where the native
           * attribute has one. */
          if (chapterSetter) {
            chapterProperty.set = function (value) {
              originalChapterInfo = arrayIsArray(value) ? value : null;
              applyChapterInfo();
            };
          }
          objectDefineProperty(real, 'chapterInfo', chapterProperty);
        }
        applyArtwork();
        if (chapterSupported) applyChapterInfo();
        return real;
      }
      MediaMetadata.prototype = NativeMediaMetadata.prototype;
      try {
        objectDefineProperty(MediaMetadata, 'length',
          { value: NativeMediaMetadata.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      try {
        o.MediaMetadata = MediaMetadata;
      } catch (err) { /* the native constructor stands */ }
      if (o.MediaMetadata === MediaMetadata) {
        stampConstructor(NativeMediaMetadata, MediaMetadata);
      }
      /* The prototype's artwork / chapterInfo setters stand
       * wrapped too: reading the descriptor off
       * MediaMetadata.prototype and calling its setter on an
       * instance would otherwise hand the browser the artwork
       * address as written, fetched directly outside the
       * service worker, around the instance's own shadow
       * accessor. The wrapper routes to that shadow where the
       * instance carries one, so the page reads its own list
       * back; an instance without one (another realm's) gets
       * the same fetched-to-data: treatment here. */
      var protoGenerations = new NativeWeakMap();
      function judgedEntries(list) {
        return listFilter((arrayIsArray(list) ? list : []),
          function (entry) {
            return entry && typeof entry === 'object' &&
              entry.src != null && entry.src !== '';
          });
      }
      function judgedNativeList(entries, srcs) {
        var list = [];
        listForEach(entries, function (entry, index) {
          if (!srcs[index]) return;
          var copy = {};
          listForEach(objectKeys(entry), function (key) {
            copy[key] = entry[key];
          });
          copy.src = srcs[index];
          pushItem(list, copy);
        });
        return list;
      }
      function nextGeneration(instance, key) {
        var generations = stateGet(protoGenerations, instance);
        if (!generations) {
          generations = {};
          stateSet(protoGenerations, instance, generations);
        }
        generations[key] = (generations[key] || 0) + 1;
        return generations[key];
      }
      function generationStands(instance, key, generation) {
        var generations = stateGet(protoGenerations, instance);
        return !!generations && generations[key] === generation;
      }
      function setJudgedArtwork(instance, entries) {
        var generation = nextGeneration(instance, 'artwork');
        var immediate = listMap(entries, function (entry) {
          var form = immediateBrowserImage(NativeString(entry.src));
          return form === undefined ? null : form;
        });
        callFn(nativeSetters.artwork, instance,
          judgedNativeList(entries, immediate));
        promiseThen(promiseAll(listMap(entries, function (entry) {
          return browserImageUrl(entry.src);
        })), function (srcs) {
          if (generationStands(instance, 'artwork', generation)) {
            try {
              callFn(nativeSetters.artwork, instance,
                judgedNativeList(entries, srcs));
            } catch (err) { /* the immediate list stands */ }
          }
        });
      }
      function setJudgedChapterInfo(instance, chapters) {
        var generation = nextGeneration(instance, 'chapterInfo');
        var perChapter = listMap(chapters, function (chapter) {
          return judgedEntries(chapter && chapter.artwork);
        });
        var build = function (srcsByChapter) {
          return listMap(chapters, function (chapter, index) {
            var copy = {};
            listForEach(objectKeys(chapter || {}), function (key) {
              if (key !== 'artwork') copy[key] = chapter[key];
            });
            copy.artwork = judgedNativeList(
              perChapter[index], srcsByChapter[index]);
            return copy;
          });
        };
        var immediate = listMap(perChapter, function (entries) {
          return listMap(entries, function (entry) {
            var form = immediateBrowserImage(NativeString(entry.src));
            return form === undefined ? null : form;
          });
        });
        callFn(nativeSetters.chapterInfo, instance, build(immediate));
        promiseThen(promiseAll(listMap(perChapter, function (entries) {
          return promiseAll(listMap(entries, function (entry) {
            return browserImageUrl(entry.src);
          }));
        })), function (srcsByChapter) {
          if (generationStands(instance, 'chapterInfo', generation)) {
            try {
              callFn(nativeSetters.chapterInfo, instance,
                build(srcsByChapter));
            } catch (err) { /* the immediate list stands */ }
          }
        });
      }
      listForEach(['artwork', 'chapterInfo'], function (key) {
        var desc = objectGetOwnPropertyDescriptor(
          NativeMediaMetadata.prototype, key);
        if (!desc || !desc.set || !desc.configurable) return;
        try {
          objectDefineProperty(NativeMediaMetadata.prototype, key, {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: function (value) {
              if (!isInstance(this, NativeMediaMetadata)) {
                throw new NativeTypeError('Illegal invocation');
              }
              var own = objectGetOwnPropertyDescriptor(this, key);
              if (own && own.set) {
                callFn(own.set, this, value);
                return;
              }
              if (key === 'artwork') {
                setJudgedArtwork(this, judgedEntries(value));
              } else {
                setJudgedChapterInfo(this,
                  arrayIsArray(value) ? value : []);
              }
            }
          });
        } catch (err) { /* the native setter stands */ }
      });
    });

    /* ---- autoplay and nested delegation ---------------------------------- */
    /*
     * The browser's autoplay allowance is held by the proxy origin
     * as a whole: operating the shell is interacting with that
     * origin, so a first-visit site could autoplay with sound,
     * which an ordinary browser refuses until the user has
     * interacted with the site itself. Audible playback therefore
     * stands only where it would in an ordinary tab: the user has
     * interacted with this document, or with a document of the
     * same real origin earlier in this shell, or every cross-origin
     * embedding of this document delegated autoplay
     * (boot.autoplayAllowed, collected by the plugin). Muted
     * playback stands as it does natively. The price is a video
     * with no audio track that autoplays unmuted: nothing here can
     * tell it from an audible one before it plays, so it too waits
     * for interaction unless the page mutes it, as pages that
     * autoplay video ordinarily do. A play() the gate refuses
     * rejects as the browser's own autoplay refusal does; playback
     * started by the autoplay attribute, or made audible by a
     * script unmuting it, is paused as it starts. Whether a
     * medium is audible is read through the native muted and
     * volume getters captured below, never the element's own
     * properties: a descriptor the page defines on the element
     * (or on the prototype) reading muted or volume 0 would
     * otherwise pass the gate while the medium sounds. The hold
     * stands on the window and on each shadow root the page
     * creates through attachShadow, recorded above, and on an
     * open root the embed scan finds, declarative trees
     * included; a declarative closed tree cannot be recorded or
     * entered, so audible autoplay inside one is not held, and
     * the tab's audible state does not reach it either
     * (container/tab-audio.js).
     *
     * Fullscreen stands on the same delegation collection: a
     * cross-origin embed its page did not delegate fullscreen to
     * (allow / allowfullscreen) cannot enter it, and
     * fullscreenEnabled reads false there, as natively. Picture in
     * picture needs no such gate: its default delegation already
     * reaches a cross-origin embed in an ordinary browser.
     * Document picture-in-picture cannot stand at all here - it
     * requires a top-level document and a proxied page is a frame -
     * and the native refusal is left as it is.
     */
    function audibleAutoplayAllowed() {
      return !!boot.autoplayAllowed || gesture.count > 0;
    }
    var mediaProto = o.HTMLMediaElement && o.HTMLMediaElement.prototype;
    function mediaGetter(prop) {
      var desc = mediaProto &&
        objectGetOwnPropertyDescriptor(mediaProto, prop);
      return desc && typeof desc.get === 'function' ? desc.get : null;
    }
    var nativeMediaMuted = mediaGetter('muted');
    var nativeMediaVolume = mediaGetter('volume');
    var nativeMediaPaused = mediaGetter('paused');
    function mediaAudible(el) {
      try {
        return !!el && !!nativeMediaMuted && !!nativeMediaVolume &&
          !callFn(nativeMediaMuted, el) &&
          callFn(nativeMediaVolume, el) > 0;
      } catch (err) {
        return false;
      }
    }
    install(function () {
      var proto = o.HTMLMediaElement && o.HTMLMediaElement.prototype;
      if (!proto || typeof proto.play !== 'function') return;
      var nativePlay = proto.play;
      installWrapper(proto, 'play', function () {
        if (!isInstance(this, NativeHTMLMediaElement)) {
          return promiseReject(new NativeTypeError('Illegal invocation'));
        }
        if (mediaAudible(this) && !audibleAutoplayAllowed()) {
          return promiseReject(deniedError('NotAllowedError',
            "play() failed because the user didn't interact with " +
            'the document first.'));
        }
        return applyFn(nativePlay, this, arguments);
      }, function () {
        return promiseReject(notAllowed('autoplay'));
      });
      /* Playback no play() call started - the autoplay attribute -
       * and playback a script makes audible by unmuting: paused
       * as it starts, where the gate above would have refused it.
       * Capture on the window, and on each shadow root recorded
       * or found (the section header): a shadow tree's media
       * events do not cross to the document. The element is
       * judged and paused through the native getters and pause
       * captured at install, so a descriptor or a pause the page
       * defines on it cannot stand in for the medium's state. */
      var nativePause = proto.pause;
      var holdElement = function (el) {
        if (!mediaAudible(el) || audibleAutoplayAllowed()) return;
        try {
          if (nativeMediaPaused && !callFn(nativeMediaPaused, el)) {
            callFn(nativePause, el);
          }
        } catch (err) { /* the element stands as it was */ }
      };
      /* The page's own muted intent, by element, from the
       * setter below. The shell's site mute silences an
       * element by setting muted itself and restores the
       * state it recorded on unmute (container/tab-audio.js);
       * a page muting its own media while the site mute
       * already holds it muted changes nothing observable -
       * no volumechange stands for a same-value set - so the
       * shell's record cannot learn of it, and its restore
       * would unmute media the page muted. The intent stands
       * here instead: an unmute that did not pass through
       * this setter, while the page's last set was muted,
       * is put back as its volumechange passes. A page
       * unmuting through the setter updates the intent
       * first and stands. The price is an unmute through
       * another realm's setter, or an own descriptor the
       * page defined over the prototype's, standing refused
       * the same way while an earlier muted set stands. */
      var pageMutedIntent = new NativeWeakMap();
      var mutedDesc = objectGetOwnPropertyDescriptor(proto, 'muted');
      var nativeMutedSet = mutedDesc && mutedDesc.set;
      if (nativeMutedSet && mutedDesc.configurable) {
        try {
          objectDefineProperty(proto, 'muted', {
            configurable: true,
            enumerable: mutedDesc.enumerable,
            get: mutedDesc.get,
            set: facadeFunction(function (value) {
              if (this && (typeof this === 'object' ||
                  typeof this === 'function')) {
                stateSet(pageMutedIntent, this, !!value);
              }
              callFn(nativeMutedSet, this, value);
            }, 'set muted')
          });
        } catch (err) { /* the native setter stands */ }
      }
      var restorePageMute = function (el) {
        try {
          if (el && nativeMutedSet && nativeMediaMuted &&
              stateGet(pageMutedIntent, el) === true &&
              !callFn(nativeMediaMuted, el)) {
            callFn(nativeMutedSet, el, true);
          }
        } catch (err) { /* the element stands as it was */ }
      };
      var holdAudible = function (ev) {
        if (ev && ev.type === 'volumechange') {
          restorePageMute(ev.target);
        }
        holdElement(ev && ev.target);
      };
      callFn(nativeAddEventListener, o, 'play', holdAudible, true);
      callFn(nativeAddEventListener, o, 'volumechange', holdAudible, true);
      var heldRoots = new NativeWeakSet();
      var rootQuery = o.DocumentFragment &&
        o.DocumentFragment.prototype.querySelectorAll;
      var watchMediaRoot = function (root) {
        if (!root || stateHas(heldRoots, root)) return;
        stateAdd(heldRoots, root);
        try {
          callFn(nativeAddEventListener, root, 'play', holdAudible, true);
          callFn(nativeAddEventListener, root, 'volumechange', holdAudible, true);
        } catch (err) { /* the play() gate above stands */ }
        /* A root found after its media already started - a
         * declarative tree the scan reaches at
         * DOMContentLoaded, or inserted markup the observer
         * reports - is judged as it stands, not only on its
         * next event. */
        try {
          var media = callFn(rootQuery, root, 'audio, video');
          for (var i = 0; i < media.length; i++) holdElement(media[i]);
        } catch (err) { /* no media to judge */ }
      };
      pushItem(shadowWatchers, watchMediaRoot);
      /* An open root already standing in a parsed document when
       * this installs; one parsed later is found by the embed
       * scan and handed over the same way. */
      try {
        var hosts = queryAll(patchDocument, '*');
        for (var i = 0; i < hosts.length; i++) {
          var hostShadow = getShadowRoot(hosts[i]);
          if (hostShadow) watchMediaRoot(hostShadow);
        }
      } catch (err) { /* no document to scan yet */ }
    });
    /* URL-valued reads the vendor traps leave in proxied form: a
     * medium's currentSrc, a submitter's formAction, a link's
     * imageSrcset, an image's or object's useMap, a base
     * element's href and a stylesheet's (and
     * an @import rule's) href name the /sj/ address, or the app
     * origin for base, where the same reads on a link, an image
     * or a form name the site's address - a page building a
     * share or callback address from one of them builds one
     * that opens nowhere outside this shell. Each getter
     * answers the real address the proxied form names; a value
     * in no proxied form (empty, blob:, data:, a sheet with no
     * href) stands as the native getter answers it, and the
     * element attributes the browser loads from are untouched.
     * imageSrcset and useMap reflect their content attribute
     * as written, as img.srcset does, so the attribute is
     * the answer. A base
     * href resolves its attribute against this document's real
     * address, as a browser resolves it against the document
     * base; no attribute answers that address, an empty one
     * answers empty, as natively. A pageswap activation is
     * the same read one step removed: its entries name the
     * proxied addresses, and the browser hands it over on a
     * cross-site navigation too, the app origin standing
     * same throughout, where a browser answers null there
     * and the old page learns no destination. The entry
     * addresses answer real, and an activation whose ends
     * name different real origins stands null. */
    install(function () {
      function decoded(value) {
        if (typeof value !== 'string' || !value) return value;
        try {
          var real = decodeProxied(value);
          return real ? real.href : value;
        } catch (err) {
          return value;
        }
      }
      function wrapUrlGetter(ctorName, prop, transform) {
        var ctor = o[ctorName];
        var proto = ctor && ctor.prototype;
        if (!proto) return;
        var desc = objectGetOwnPropertyDescriptor(proto, prop);
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        var nativeGet = desc.get;
        try {
          objectDefineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get: facadeFunction(function () {
              if (!isInstance(this, ctor)) {
                throw new NativeTypeError('Illegal invocation');
              }
              return callFn(transform, this, callFn(nativeGet, this));
            }, 'get ' + prop),
            set: desc.set
          });
        } catch (err) { /* this read stays in proxied form */ }
      }
      wrapUrlGetter('HTMLMediaElement', 'currentSrc', decoded);
      wrapUrlGetter('HTMLButtonElement', 'formAction', decoded);
      wrapUrlGetter('HTMLInputElement', 'formAction', decoded);
      wrapUrlGetter('StyleSheet', 'href', decoded);
      wrapUrlGetter('CSSImportRule', 'href', decoded);
      wrapUrlGetter('HTMLLinkElement', 'imageSrcset', function () {
        return callFn(getAttr, this, 'imagesrcset') || '';
      });
      wrapUrlGetter('HTMLImageElement', 'useMap', function () {
        return callFn(getAttr, this, 'usemap') || '';
      });
      wrapUrlGetter('HTMLObjectElement', 'useMap', function () {
        return callFn(getAttr, this, 'usemap') || '';
      });
      wrapUrlGetter('HTMLBaseElement', 'href', function (value) {
        var real = decoded(value);
        if (real !== value) return real;
        var attr = callFn(getAttr, this, 'href');
        if (attr === '') return '';
        var here = currentRealUrl();
        if (!here) return value;
        if (attr === null) return here.href;
        try {
          return decoded(new NativeURL(attr, here).href);
        } catch (err) {
          return value;
        }
      });
      /* The entry type's global stands deleted with the
       * Navigation API, so its prototype is reached through
       * an activation's entries the first time one is read
       * and wrapped there, once. */
      var wrappedEntryProtos = new NativeWeakSet();
      function wrapEntryUrl(entry) {
        if (!entry) return;
        var proto = objectGetPrototypeOf(entry);
        if (!proto || stateHas(wrappedEntryProtos, proto)) return;
        stateAdd(wrappedEntryProtos, proto);
        var desc = objectGetOwnPropertyDescriptor(proto, 'url');
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        var nativeGet = desc.get;
        try {
          objectDefineProperty(proto, 'url', {
            configurable: true,
            enumerable: desc.enumerable,
            get: facadeFunction(function () {
              return decoded(callFn(nativeGet, this));
            }, 'get url')
          });
        } catch (err) { /* this read stays in proxied form */ }
      }
      wrapUrlGetter('PageSwapEvent', 'activation', function (value) {
        if (!value) return value;
        wrapEntryUrl(value.from);
        wrapEntryUrl(value.entry);
        var from = value.from && value.from.url;
        var entry = value.entry && value.entry.url;
        if (from && entry && originOf(from) !== originOf(entry)) {
          return null;
        }
        return value;
      });
    });
    /* A linked stylesheet whose load answers an error status
     * stands empty and readable in a browser, its rules
     * insertable and deletable; a sheet the service worker
     * answers with an error status is not origin-clean, so
     * cssRules and the rule entry points throw SecurityError
     * where the same sheet from the network answers an empty
     * list. The same throw stands on a same-site sheet in an
     * about: document, whose load does not reach the site.
     * For a sheet naming this document's own origin - its
     * embedder's, for an about: document - a constructed
     * sheet stands behind the reads and the rule entry
     * points, empty as the failed sheet is; a rule inserted
     * there reads back through cssRules but does not apply
     * to the document, where a browser applies it. A sheet
     * naming another origin, and any sheet in a sandboxed
     * document, keeps the native throw, as a browser throws
     * there. */
    install(function () {
      var proto = o.CSSStyleSheet && o.CSSStyleSheet.prototype;
      if (!proto) return;
      var shadows = new NativeWeakMap();
      function effectiveOrigin() {
        if (sandboxOpaqueDocument()) return null;
        if (boot.aboutDocument && boot.documentBaseUrl) {
          return originOf(boot.documentBaseUrl);
        }
        var here = currentRealUrl();
        return here ? here.origin : null;
      }
      function shadowFor(sheet) {
        var href;
        try { href = sheet.href; } catch (err) { return null; }
        var origin = effectiveOrigin();
        if (!href || !origin || originOf(href) !== origin) return null;
        var shadow = stateGet(shadows, sheet);
        if (!shadow) {
          shadow = new NativeCSSStyleSheet();
          stateSet(shadows, sheet, shadow);
        }
        return shadow;
      }
      function isSecurityError(err) {
        return !!err && err.name === 'SecurityError';
      }
      listForEach(['cssRules', 'rules'], function (prop) {
        var desc = objectGetOwnPropertyDescriptor(proto, prop);
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        var nativeGet = desc.get;
        try {
          objectDefineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get: facadeFunction(function () {
              if (!isInstance(this, NativeCSSStyleSheet)) {
                throw new NativeTypeError('Illegal invocation');
              }
              try {
                return callFn(nativeGet, this);
              } catch (err) {
                var shadow = isSecurityError(err) &&
                  shadowFor(this);
                if (!shadow) throw err;
                return shadow.cssRules;
              }
            }, 'get ' + prop)
          });
        } catch (err) { /* this read stays as it was */ }
      });
      listForEach(['insertRule', 'deleteRule', 'addRule', 'removeRule'], function (method) {
          var nativeMethod = proto[method];
          if (typeof nativeMethod !== 'function') return;
          installWrapper(proto, method, function () {
            if (!isInstance(this, NativeCSSStyleSheet)) {
              throw new NativeTypeError('Illegal invocation');
            }
            try {
              return applyFn(nativeMethod, this, arguments);
            } catch (err) {
              var shadow = isSecurityError(err) && shadowFor(this);
              if (!shadow) throw err;
              return applyFn(shadow[method], shadow, arguments);
            }
          });
        });
    });
    /* Web Audio: a context created before interaction starts
     * suspended in an ordinary tab, and resume() waits for a
     * gesture; the shared proxy origin would let both run at once.
     * A context that starts running is suspended back, and resume()
     * resolves once the user interacts with the document, then
     * resumes natively. An offline context renders nothing audible
     * and stands. */
    install(function () {
      var NativeAudioContext = o.AudioContext || o.webkitAudioContext;
      if (typeof NativeAudioContext !== 'function') return;
      var proto = NativeAudioContext.prototype;
      if (!proto || typeof proto.resume !== 'function') return;
      var nativeResume = proto.resume;
      /* Resume calls waiting on a gesture, however many
       * contexts and calls stand behind them, share one pair
       * of listeners: a page calling resume() in a loop
       * before interacting otherwise accumulates a listener
       * pair per call for the document's life. */
      var resumeWaiters = [];
      var resumeListening = false;
      function onResumeGesture(ev) {
        if (!ev.isTrusted) return;
        callFn(nativeRemoveEventListener, o, 'pointerdown',
          onResumeGesture, true);
        callFn(nativeRemoveEventListener, o, 'keydown',
          onResumeGesture, true);
        resumeListening = false;
        var waiters = resumeWaiters;
        resumeWaiters = [];
        listForEach(waiters, function (waiter) {
          try {
            waiter.resolve(callFn(nativeResume, waiter.context));
          } catch (err) {
            waiter.reject(err);
          }
        });
      }
      installWrapper(proto, 'resume', function () {
        if (!isInstance(this, NativeAudioContext)) {
          return promiseReject(new NativeTypeError('Illegal invocation'));
        }
        if (audibleAutoplayAllowed() || this.state === 'closed') {
          return applyFn(nativeResume, this, arguments);
        }
        var that = this;
        return new NativePromise(function (resolve, reject) {
          pushItem(resumeWaiters, {
            context: that, resolve: resolve, reject: reject
          });
          if (!resumeListening) {
            resumeListening = true;
            callFn(nativeAddEventListener, o, 'pointerdown',
              onResumeGesture, true);
            callFn(nativeAddEventListener, o, 'keydown',
              onResumeGesture, true);
          }
        });
      }, function () {
        return promiseReject(notAllowed('autoplay'));
      });
      function AudioContext(options) {
        if (!new.target) {
          throw new NativeTypeError(
            "Failed to construct 'AudioContext': Please use the 'new' operator.");
        }
        /* A sink named by the id this site was handed reaches
         * the native constructor as the browser's own, as
         * setSinkId's does, under the same speaker-selection
         * judgement: a delegation denying the feature refuses
         * it, and an id this document never handed out - a
         * stored one, or the browser's own learned elsewhere -
         * is refused here, where setSinkId's native call
         * refuses it and the constructor's would silently
         * stand the context on that device. An empty id and
         * the { type: 'none' } form name no device and stand
         * as written; a value the native conversion refuses
         * (null, a symbol, a dictionary naming no type) stands
         * for the native constructor to refuse in its words. */
        if (options && (typeof options === 'object' ||
            typeof options === 'function')) {
          var sinkId = options.sinkId;
          if (sinkId !== undefined && sinkId !== null &&
              typeof sinkId !== 'object' &&
              typeof sinkId !== 'function' &&
              typeof sinkId !== 'symbol') {
            var sinkText = NativeString(sinkId);
            if (sinkText !== '') {
              if (delegationDenies('speaker-selection')) {
                throw notAllowed('speaker-selection');
              }
              var rawSink = rawDeviceId(sinkText);
              if (rawSink === sinkText) {
                throw deniedError('NotFoundError',
                  "Failed to construct 'AudioContext': " +
                  "The device '" + sinkText + "' is not found.");
              }
              var copy = {};
              listForEach(['latencyHint', 'sampleRate', 'renderSizeHint'], function (key) {
                  if (key in options) copy[key] = options[key];
                });
              copy.sinkId = rawSink;
              options = copy;
            }
          }
        }
        var context = reflectConstruct(NativeAudioContext,
          options === undefined ? [] : [options],
          new.target === AudioContext
            ? NativeAudioContext : new.target);
        if (!audibleAutoplayAllowed() && context.state === 'running' &&
            typeof context.suspend === 'function') {
          try {
            var suspended = context.suspend();
            if (suspended && typeof suspended.then === 'function') {
              promiseThen(suspended, null,
                function () { /* stands running */ });
            }
          } catch (err) { /* stands running */ }
        }
        return context;
      }
      AudioContext.prototype = NativeAudioContext.prototype;
      try {
        o.AudioContext = AudioContext;
      } catch (err) { /* the native constructor stands */ }
      if (o.webkitAudioContext) {
        try {
          o.webkitAudioContext = AudioContext;
        } catch (err) { /* the native constructor stands */ }
      }
      if (o.AudioContext === AudioContext) {
        stampConstructor(NativeAudioContext, AudioContext);
      }
    });
    /* Speech synthesis stands on the autoplay gate above: the
     * browser's own allowance is the proxy origin's as a whole,
     * so a first-visit site could speak with no gesture at all
     * (speaking reads true on the call). An utterance spoken
     * before interaction is held here and handed to the native
     * synthesis once the user interacts with the document, as
     * a suspended AudioContext's resume waits; pending reads
     * true while one stands held. cancel() drops what is held,
     * with the canceled error a native cancel answers, and
     * still cancels natively. A pause standing when the
     * interaction lands keeps the flushed utterances paused,
     * as the native queue would. */
    install(function () {
      var NativeSpeechSynthesis = o.SpeechSynthesis;
      var proto = NativeSpeechSynthesis &&
        NativeSpeechSynthesis.prototype;
      if (!proto || typeof proto.speak !== 'function') return;
      var nativeSpeak = proto.speak;
      var nativeCancel = proto.cancel;
      var held = [];
      var listening = false;
      function onSpeechGesture(ev) {
        if (!ev.isTrusted) return;
        callFn(nativeRemoveEventListener, o, 'pointerdown',
          onSpeechGesture, true);
        callFn(nativeRemoveEventListener, o, 'keydown',
          onSpeechGesture, true);
        listening = false;
        var queue = held;
        held = [];
        listForEach(queue, function (entry) {
          try {
            callFn(nativeSpeak, entry.synth, entry.utterance);
          } catch (err) { /* the utterance stands dropped */ }
        });
      }
      installWrapper(proto, 'speak', function (utterance) {
        if (!isInstance(this, NativeSpeechSynthesis)) {
          throw new NativeTypeError('Illegal invocation');
        }
        if (audibleAutoplayAllowed()) {
          return callFn(nativeSpeak, this, utterance);
        }
        pushItem(held, { synth: this, utterance: utterance });
        if (!listening) {
          listening = true;
          callFn(nativeAddEventListener, o, 'pointerdown',
            onSpeechGesture, true);
          callFn(nativeAddEventListener, o, 'keydown',
            onSpeechGesture, true);
        }
        return undefined;
      }, function () { return undefined; });
      if (typeof nativeCancel === 'function') {
        installWrapper(proto, 'cancel', function () {
          if (!isInstance(this, NativeSpeechSynthesis)) {
            throw new NativeTypeError('Illegal invocation');
          }
          var queue = held;
          held = [];
          var self = this;
          listForEach(queue, function (entry) {
            if (entry.synth !== self) {
              pushItem(held, entry);
              return;
            }
            try {
              var ev = typeof NativeSpeechSynthesisErrorEvent ===
                  'function'
                ? new NativeSpeechSynthesisErrorEvent('error',
                    { utterance: entry.utterance, error: 'canceled' })
                : new NativeEvent('error');
              callFn(nativeDispatchEvent, entry.utterance, ev);
            } catch (err) { /* the utterance stands dropped */ }
          });
          return callFn(nativeCancel, this);
        }, function () { return undefined; });
      }
      var pendingDesc = objectGetOwnPropertyDescriptor(proto, 'pending');
      if (pendingDesc && typeof pendingDesc.get === 'function' &&
          pendingDesc.configurable) {
        var nativePending = pendingDesc.get;
        try {
          objectDefineProperty(proto, 'pending', {
            configurable: true,
            enumerable: pendingDesc.enumerable,
            get: function () {
              if (!isInstance(this, NativeSpeechSynthesis)) {
                throw new NativeTypeError('Illegal invocation');
              }
              var self = this;
              return callFn(nativePending, this) ||
                listSome(held, function (entry) {
                  return entry.synth === self;
                });
            }
          });
        } catch (err) { /* pending stands native */ }
      }
    });
    /* Fullscreen itself is delegated without the dialog, but
     * a keyboardLock named in its options captures keys the
     * way navigator.keyboard.lock does, which the shell
     * confirms as window management; left standing, the
     * option took the lock around that confirmation. The
     * lock is dropped instead of confirmed: asking first
     * would spend the transient activation the fullscreen
     * request itself needs, so the page enters fullscreen
     * without the lock, as a request naming no lock does,
     * and a value naming no lock the browser knows stands
     * dropped the same way rather than refused. Only an
     * explicit 'none' stands, as written. The options are
     * snapshotted where they name a lock - each known member
     * read once into the copy the native call receives - so
     * a member answering one way for the judgement and
     * another for the native call cannot smuggle the lock
     * past it; options naming no lock stand untouched. The
     * prefixed forms read the same options and stand under
     * the same judgement. */
    install(function () {
      var proto = o.Element && o.Element.prototype;
      if (!proto) return;
      listForEach(['requestFullscreen', 'webkitRequestFullscreen',
       'mozRequestFullScreen'], function (key) {
          if (typeof proto[key] !== 'function') return;
          var nativeRequest = proto[key];
          installWrapper(proto, key, function () {
            if (delegationDenies('fullscreen')) {
              return promiseReject(new NativeTypeError(
                'Disallowed by permissions policy'));
            }
            var args = arguments;
            var options = args[0];
            if (options && (typeof options === 'object' ||
                  typeof options === 'function')) {
              var copy;
              try {
                if ('keyboardLock' in options) {
                  copy = {};
                  if ('navigationUI' in options) {
                    copy.navigationUI = options.navigationUI;
                  }
                  if (options.keyboardLock === 'none') {
                    copy.keyboardLock = 'none';
                  }
                }
              } catch (err) {
                /* The conversion error the native call answers
                 * with: a rejection, or the prefixed form's
                 * synchronous throw. */
                if (key === 'webkitRequestFullscreen') throw err;
                return promiseReject(err);
              }
              if (copy) {
                args = callFn(arraySlice, args);
                args[0] = copy;
              }
            }
            return applyFn(nativeRequest, this, args);
          }, function () {
            return promiseReject(new NativeTypeError(
              'Disallowed by permissions policy'));
          });
        });
      var docProto = o.Document && o.Document.prototype;
      listForEach(['fullscreenEnabled', 'webkitFullscreenEnabled',
       'mozFullScreenEnabled'], function (key) {
        var desc = docProto && objectGetOwnPropertyDescriptor(
          docProto, key);
        if (!desc || !desc.get || !desc.configurable) return;
        var nativeGet = desc.get;
        try {
          objectDefineProperty(docProto, key, {
            configurable: true,
            enumerable: desc.enumerable,
            get: function () {
              if (delegationDenies('fullscreen')) return false;
              return callFn(nativeGet, this);
            }
          });
        } catch (err) { /* the native getter stands */ }
      });
    });

    /* ---- CSS values the vendor rewriter does not reach ------------------- */
    /*
     * Scramjet rewrites the CSS text it is handed - url(), an @import
     * string and the image-set string form (the vendor patch in
     * scramjet.js) - on the paths it hooks: a style element or
     * attribute, an external sheet, CSSStyleSheet insertRule / replace /
     * replaceSync, setProperty, cssText, the HTMLElement style proxy and
     * CSSStyleValue.parse. It does not reach Web Animations keyframes,
     * addRule, a grouping rule's insertRule, a keyframes rule's
     * appendRule, direct assignment on a rule's declaration, an SVG or
     * MathML element's style, a non-string assignment or a descriptor
     * value on an HTMLElement's style (its vendor proxy rewrites
     * string assignments only and forwards defineProperty), the
     * Typed OM entry points beside parse
     * (StylePropertyMap set / append, parseAll, CSSUnparsedValue), or
     * CSS.registerProperty's initialValue. A real address in any of
     * those was fetched as written, and commitStyles wrote it into the
     * style attribute in plain form.
     *
     * One scanner below rewrites those values, mirroring the vendor
     * rewriteCss forms: url(), an @import string, a string at the
     * top level of image-set() / -webkit-image-set() (a type("...")
     * string and a url("...") inside it are not image addresses),
     * a var() fallback string standing as an image-set() option,
     * and a custom property or @property initial-value whose whole
     * value is one absolute-address string, which image-set(var())
     * would otherwise load as written. Strings elsewhere are text,
     * not load targets, and stand; a
     * fragment-only url(#id) is a same-document reference and stands.
     * An address already in proxied form under this frame's prefix
     * stands on both sides - the vendor rewriteCss leaves it too - so
     * a value crossing both rewriters is rewritten once. Relative
     * addresses resolve against the document base, or against the
     * owning sheet's address on the rule and sheet entry points,
     * where that is the base the browser would use.
     */
    var nativeCssSetProperty = boot.nativeCssSetProperty
      ? function (decl, name, value) {
          return callHost(boot.nativeCssSetProperty, null,
            [decl, name, value]);
        }
      : null;
    var nativeCssGetPropertyValue = boot.nativeCssGetPropertyValue
      ? function (decl, name) {
          return callHost(boot.nativeCssGetPropertyValue, null,
            [decl, name]);
        }
      : null;
    /* A Typed OM value read back in real form is rebuilt through
     * the native parse / constructor: the vendor-hooked parse and
     * the patch's own CSSUnparsedValue constructor rewrite the
     * address back into proxied form. */
    var nativeCssStyleValueParse = boot.nativeCssStyleValueParse
      ? function (name, text) {
          return callHost(boot.nativeCssStyleValueParse, null,
            [name, text]);
        }
      : null;
    var nativeCssUnparsedValue = boot.nativeCssUnparsedValue
      ? function (members) {
          return callHost(boot.nativeCssUnparsedValue, null,
            [members]);
        }
      : null;

    /* A CSS escape sequence read as the character it names, so an
     * escaped function name or address is judged as the browser
     * parses it. */
    function cssUnescape(text) {
      return stringReplace(NativeString(text), /\\(?:\r\n|[\n\r\f])|\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([\s\S])/g,
        function (match, hex, ch) {
          if (hex) {
            var cp = nativeParseInt(hex, 16);
            return cp === 0 || cp > 0x10ffff ||
              (cp >= 0xd800 && cp <= 0xdfff)
              ? '\uFFFD' : stringFromCodePoint(cp);
          }
          return ch || '';
        });
    }

    function cssStringEnd(text, start) {
      var quote = text[start];
      for (var i = start + 1; i < text.length; i++) {
        var ch = text[i];
        if (ch === '\\') i++;
        else if (ch === quote) return i + 1;
        else if (ch === '\n' || ch === '\r' || ch === '\f') break;
      }
      return text.length;
    }

    /* The index of the ')' matching the '(' at open, or -1. Strings
     * and comments inside do not count, and an escaped parenthesis
     * is text. */
    function cssParenEnd(text, open) {
      var depth = 0;
      for (var i = open; i < text.length;) {
        var ch = text[i];
        if (ch === '/' && text[i + 1] === '*') {
          var commentEnd = indexOfOf(text, '*/', i + 2);
          i = commentEnd === -1 ? text.length : commentEnd + 2;
          continue;
        }
        if (ch === '"' || ch === "'") {
          i = cssStringEnd(text, i);
          continue;
        }
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) return i;
        }
        i++;
      }
      return -1;
    }

    /* Whitespace and comments from start, skipped: the index
     * of the next token. */
    function cssSkipWs(text, start) {
      var i = start;
      while (i < text.length) {
        if (regexpTest(/\s/, text[i])) {
          i++;
          continue;
        }
        if (text[i] === '/' && text[i + 1] === '*') {
          var commentEnd = indexOfOf(text, '*/', i + 2);
          i = commentEnd === -1 ? text.length : commentEnd + 2;
          continue;
        }
        break;
      }
      return i;
    }

    /* The index of the first comma at the top level of a
     * function body, or -1: a var() fallback starts there. */
    function cssTopLevelComma(text) {
      var depth = 0;
      for (var i = 0; i < text.length;) {
        var ch = text[i];
        if (ch === '/' && text[i + 1] === '*') {
          var commentEnd = indexOfOf(text, '*/', i + 2);
          i = commentEnd === -1 ? text.length : commentEnd + 2;
          continue;
        }
        if (ch === '"' || ch === "'") {
          i = cssStringEnd(text, i);
          continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (ch === ',' && depth === 0) return i;
        i++;
      }
      return -1;
    }

    /* The identifier at start, escapes included, or null. */
    function readCssIdent(text, start) {
      var i = start;
      while (i < text.length) {
        var ch = text[i];
        if (ch === '\\') {
          var esc = regexpExec(/^\\(?:[0-9a-fA-F]{1,6}[ \t\n\r\f]?|[\s\S])/, sliceOf(text, i));
          if (!esc) break;
          i += esc[0].length;
          continue;
        }
        var code = stringCharCodeAt(text, i);
        if (regexpTest(/[-_a-zA-Z0-9]/, ch) || code >= 0x80) {
          i++;
          continue;
        }
        break;
      }
      return i > start ? { text: sliceOf(text, start, i), end: i } : null;
    }

    /* An address already in proxied form under this frame's prefix,
     * as a path or absolute on this app's origin. The vendor
     * rewriteCss leaves the same forms, so neither side rewrites
     * the other's work a second time. */
    function isProxiedCssUrl(text) {
      if (!framePrefix) return false;
      if (indexOfOf(text, framePrefix) === 0) return true;
      try {
        var u = new NativeURL(text);
        return u.origin === getLocation(o).origin &&
          indexOfOf(u.pathname, framePrefix) === 0;
      } catch (err) {
        return false;
      }
    }

    /* The proxied form of one CSS address, or null when it stands:
     * empty, fragment-only, already proxied, or a scheme the
     * browser does not load as a CSS resource. A blob: / data:
     * address is encoded whole, as the vendor rewriter encodes it,
     * so a blob origin naming the real site does not sit plain in
     * a load position. The form written is the vendor rewriter's:
     * absolute on this app's origin under the frame prefix, so the
     * vendor unrewriteCss reads it back instead of logging it as
     * an unexpected address. */
    function rewriteCssUrl(raw, base) {
      var text = stringTrim(cssUnescape(raw));
      if (!text || text[0] === '#' || !framePrefix) return null;
      if (isProxiedCssUrl(text)) return null;
      var origin = '';
      try {
        var appOrigin = getLocation(o).origin;
        if (appOrigin && appOrigin !== 'null') origin = appOrigin;
      } catch (err) { /* the path form stands */ }
      if (regexpTest(/^data:/i, text)) {
        return origin + framePrefix + codecEncode(text);
      }
      if (regexpTest(/^blob:/i, text)) {
        /* Another site's blob stands as written and the browser
         * refuses it; encoding it whole would load it through
         * the proxy, every blob being held on the proxy origin. */
        var here = currentRealUrl();
        if (!here || blobEmbeddedOrigin(text) !== here.origin) {
          return null;
        }
        return origin + framePrefix + codecEncode(text);
      }
      /* Resolved as toAbsolute resolves: against the sheet's
       * base where one stands, else the document base (an
       * about: document standing on its embedder's), and -
       * where the base read itself throws - on the address's
       * own form, so an absolute or protocol-relative address
       * is proxied instead of standing plain for the browser
       * to fetch directly. A relative address whose base
       * could not be read stands as written and resolves
       * against the proxied document address the browser
       * holds, naming no real host. */
      var absHref = null;
      if (base) {
        try {
          var abs = new NativeURL(text, base);
          if (abs.protocol === 'http:' || abs.protocol === 'https:') {
            absHref = abs.href;
          }
        } catch (err) { /* the address's own form stands below */ }
      }
      if (!absHref) absHref = toAbsolute(text);
      if (!absHref) return null;
      return proxiedTarget(absHref);
    }

    /* The real address inside a proxied CSS address, or null when
     * it is not one under this frame's prefix. */
    function unrewriteCssUrl(raw) {
      var text = stringTrim(cssUnescape(raw));
      if (!framePrefix) return null;
      var u;
      try {
        u = new NativeURL(text, getLocation(o).href);
      } catch (err) {
        return null;
      }
      if (u.origin !== getLocation(o).origin ||
          indexOfOf(u.pathname, framePrefix) !== 0) return null;
      var encoded = sliceOf(u.pathname, framePrefix.length);
      if (!encoded) return null;
      var real;
      try {
        real = codecDecode(encoded);
      } catch (err) {
        return null;
      }
      if (!regexpTest(/^(?:https?:\/\/|blob:|data:)/i, real)) return null;
      return real + (u.hash
        ? '#' + decodeFragment(sliceOf(u.hash, 1)) : '');
    }

    /* mode 'rewrite' puts each address in proxied form,
     * 'unrewrite' reads it back, and 'judge' hands each
     * address to the judge and leaves the text as it stands:
     * the insertion gate reads CSS through this same scanner
     * (insertCssHas), so an address form the rewriting
     * reaches is a form the gate judges. */
    function scanCss(text, base, mode, inImageSet, judge) {
      var convert = function (raw) {
        if (mode === 'judge') {
          judge(raw);
          return null;
        }
        return mode === 'rewrite'
          ? rewriteCssUrl(raw, base) : unrewriteCssUrl(raw);
      };
      /* A custom property (or an @property initial-value)
       * whose whole value is one absolute-address string
       * stands in proxied form, so image-set(var(--x) 1x)
       * loads through the proxy instead of naming the real
       * address at the use site, where no rewriting can see
       * the value the variable carries. The price is the
       * definition's other uses: content: var(--x) shows the
       * proxied form, as a url() value already stands
       * proxied. A relative string and a value of more than
       * the one string stand as written: neither is
       * distinguishable from text. The vendor rewriteCss
       * reads the same form the same way, so a value crossing
       * both is converted once. */
      var convertCustom = function (raw) {
        var text2 = stringTrim(cssUnescape(raw));
        if (mode === 'judge') {
          if (insertUrlKind(text2) === 'absolute') judge(raw);
          return null;
        }
        if (mode === 'unrewrite') return unrewriteCssUrl(raw);
        if (insertUrlKind(text2) !== 'absolute' ||
            isProxiedCssUrl(text2)) return null;
        return rewriteCssUrl(raw, base);
      };
      var out = '';
      var i = 0;
      /* Whether the next token stands at the start of an
       * image-set() option, where a var() is the image
       * itself and its fallback string is the address. */
      var optionStart = true;
      while (i < text.length) {
        var ch = text[i];
        if (ch === '/' && text[i + 1] === '*') {
          var commentEnd = indexOfOf(text, '*/', i + 2);
          var stop = commentEnd === -1 ? text.length : commentEnd + 2;
          out += sliceOf(text, i, stop);
          i = stop;
          continue;
        }
        if (ch === '"' || ch === "'") {
          var strEnd = cssStringEnd(text, i);
          var token = sliceOf(text, i, strEnd);
          if (inImageSet && token.length >= 2 &&
              token[token.length - 1] === ch) {
            var inner = sliceOf(token, 1, -1);
            var next = convert(inner);
            out += next == null ? token : ch + next + ch;
          } else {
            out += token;
          }
          optionStart = false;
          i = strEnd;
          continue;
        }
        if (ch === '@') {
          var atIdent = readCssIdent(text, i + 1);
          if (atIdent &&
              stringToLowerCase(cssUnescape(atIdent.text)) === 'import') {
            out += '@' + atIdent.text;
            i = atIdent.end;
            /* Whitespace and comments up to the address stand; a
             * string there is the imported sheet, a url() is
             * handled by the function path below. */
            while (i < text.length) {
              if (regexpTest(/\s/, text[i])) {
                out += text[i];
                i++;
                continue;
              }
              if (text[i] === '/' && text[i + 1] === '*') {
                var cEnd = indexOfOf(text, '*/', i + 2);
                var cStop = cEnd === -1 ? text.length : cEnd + 2;
                out += sliceOf(text, i, cStop);
                i = cStop;
                continue;
              }
              break;
            }
            if (text[i] === '"' || text[i] === "'") {
              var q = text[i];
              var qEnd = cssStringEnd(text, i);
              var qToken = sliceOf(text, i, qEnd);
              if (qToken.length >= 2 &&
                  qToken[qToken.length - 1] === q) {
                var qInner = sliceOf(qToken, 1, -1);
                var qNext = convert(qInner);
                out += qNext == null ? qToken : q + qNext + q;
              } else {
                out += qToken;
              }
              i = qEnd;
            }
            continue;
          }
          out += ch;
          i++;
          continue;
        }
        if (regexpTest(/[-_a-zA-Z]/, ch) || ch === '\\' ||
            stringCharCodeAt(text, i) >= 0x80) {
          var ident = readCssIdent(text, i);
          if (!ident) {
            out += ch;
            i++;
            continue;
          }
          if (text[ident.end] === '(') {
            var close = cssParenEnd(text, ident.end);
            /* End of input closes an open function in CSS
             * parsing, so a truncated url() still loads as
             * written; its body runs to the end of the text. */
            var truncated = close === -1;
            if (truncated) close = text.length;
            var name = stringToLowerCase(cssUnescape(ident.text));
            var body = sliceOf(text, ident.end + 1, close);
            if (name === 'url') {
              var trimmed = stringTrim(body);
              var quote = trimmed[0] === '"' || trimmed[0] === "'"
                ? trimmed[0] : null;
              var raw = trimmed;
              if (quote) {
                /* A comment after the quoted address is not
                 * part of it: a quoted address followed by a
                 * comment loads the address. An unquoted
                 * address keeps its comment-shaped characters,
                 * which the browser reads as part of the
                 * address itself. */
                var urlStrEnd = cssStringEnd(trimmed, 0);
                if (urlStrEnd >= 2 &&
                    trimmed[urlStrEnd - 1] === quote &&
                    cssSkipWs(trimmed, urlStrEnd) >= trimmed.length) {
                  raw = sliceOf(trimmed, 1, urlStrEnd - 1);
                }
              }
              var rewritten = convert(raw);
              out += rewritten == null
                ? ident.text + '(' + body + ')'
                : ident.text + '(' +
                  (quote ? quote + rewritten + quote : rewritten) + ')';
            } else if (name === 'image-set' ||
                name === '-webkit-image-set') {
              out += ident.text + '(' +
                scanCss(body, base, mode, true, judge) + ')';
            } else if (name === 'var' && inImageSet &&
                optionStart) {
              /* A var() standing as the image option: its
               * fallback is the image address when the
               * variable is unset, so a fallback string
               * converts like an option string, nested var()
               * fallbacks included. A var() elsewhere in the
               * option (a gradient's colour, say) is not an
               * image address and takes the path below. */
              var comma = cssTopLevelComma(body);
              out += ident.text + '(' + (comma === -1
                ? scanCss(body, base, mode, false, judge)
                : sliceOf(body, 0, comma + 1) +
                  scanCss(sliceOf(body, comma + 1), base, mode,
                    true, judge)) + ')';
            } else {
              /* Any other function: a url() or image-set() nested
               * in it (a var() fallback, a cross-fade()) is still
               * a load target; its strings are not. */
              out += ident.text + '(' +
                scanCss(body, base, mode, false, judge) + ')';
            }
            optionStart = false;
            i = truncated ? text.length : close + 1;
            continue;
          }
          var identName = cssUnescape(ident.text);
          if ((stringStartsWith(identName, '--') &&
                identName.length > 2) ||
              stringToLowerCase(identName) === 'initial-value') {
            var colon = cssSkipWs(text, ident.end);
            if (text[colon] === ':') {
              var valueAt = cssSkipWs(text, colon + 1);
              var quote2 = text[valueAt];
              if (quote2 === '"' || quote2 === "'") {
                var valueEnd = cssStringEnd(text, valueAt);
                var valueToken = sliceOf(text, valueAt, valueEnd);
                if (valueToken.length >= 2 &&
                    valueToken[valueToken.length - 1] ===
                      quote2) {
                  var after = cssSkipWs(text, valueEnd);
                  var nextCh = text[after];
                  if (after >= text.length || nextCh === ';' ||
                      nextCh === '}' || nextCh === ')' ||
                      nextCh === '!') {
                    var converted = convertCustom(
                      sliceOf(valueToken, 1, -1));
                    if (converted != null) {
                      out += sliceOf(text, i, valueAt) + quote2 +
                        converted + quote2;
                      optionStart = false;
                      i = valueEnd;
                      continue;
                    }
                  }
                }
              }
            }
          }
          out += ident.text;
          optionStart = false;
          i = ident.end;
          continue;
        }
        if (ch === ',') optionStart = true;
        else if (!regexpTest(/\s/, ch)) optionStart = false;
        out += ch;
        i++;
      }
      return out;
    }

    function rewriteCssText(text, base) {
      if (typeof text !== 'string') return text;
      if (indexOfOf(text, '(') === -1 && indexOfOf(text, '@') === -1 &&
          indexOfOf(text, '--') === -1 &&
          !regexpTest(/initial-value/i, text)) {
        return text;
      }
      return scanCss(text, base, 'rewrite', false);
    }

    function isCustomPropName(name) {
      return typeof name === 'string' &&
        stringStartsWith(name, '--') && name.length > 2;
    }

    /* The lone-string form as a whole value, where the entry
     * point names the custom property beside the value
     * (setProperty's kin in the vendor hooks, a StylePropertyMap
     * write, parseAll, registerProperty's initialValue, a
     * keyframe's custom property): the same conversion the
     * declaration form takes in scanCss, and its readback. */
    function rewriteCustomPropValue(text, base) {
      if (typeof text !== 'string') return text;
      var trimmed = stringTrim(text);
      if (trimmed.length < 2 ||
          (trimmed[0] !== '"' && trimmed[0] !== "'") ||
          cssStringEnd(trimmed, 0) !== trimmed.length) {
        return text;
      }
      var inner = sliceOf(trimmed, 1, -1);
      var plain = stringTrim(cssUnescape(inner));
      if (insertUrlKind(plain) !== 'absolute' ||
          isProxiedCssUrl(plain)) return text;
      var next = rewriteCssUrl(inner, base);
      return next == null ? text : trimmed[0] + next + trimmed[0];
    }

    function unrewriteCustomPropValue(text) {
      if (typeof text !== 'string') return text;
      var trimmed = stringTrim(text);
      if (trimmed.length < 2 ||
          (trimmed[0] !== '"' && trimmed[0] !== "'") ||
          cssStringEnd(trimmed, 0) !== trimmed.length) {
        return text;
      }
      var next = unrewriteCssUrl(sliceOf(trimmed, 1, -1));
      return next == null ? text : trimmed[0] + next + trimmed[0];
    }

    function unrewriteCssText(text) {
      /* A proxied address can stand CSS-escaped, as a Typed OM
       * custom property value serialises it (url(http\:\/\/...)),
       * where the plain prefix does not appear; the scanner reads
       * the escapes, so such a text is scanned too. */
      if (typeof text !== 'string' || !framePrefix ||
          (indexOfOf(text, framePrefix) === -1 &&
            indexOfOf(text, '\\/') === -1)) return text;
      return scanCss(text, null, 'unrewrite', false);
    }

    /* A camelCase property name as the hyphen name Typed OM and
     * setProperty take; a hyphen name and a custom property stand
     * as written. */
    function cssPropHyphen(name) {
      if (typeof name !== 'string' || isCustomPropName(name)) {
        return name;
      }
      if (name === 'cssFloat') return 'float';
      var hyphen = stringReplace(name, /[A-Z]/g, function (ch) {
        return '-' + stringToLowerCase(ch);
      });
      return regexpTest(/^(?:webkit|moz|ms)-/, hyphen)
        ? '-' + hyphen : hyphen;
    }

    /* The members a CSSUnparsedValue holds as stored, through the
     * native iterator captured before the readback wrap below
     * replaces it. */
    var nativeUnparsedIterator = o.CSSUnparsedValue &&
      o.CSSUnparsedValue.prototype &&
      o.CSSUnparsedValue.prototype[symbolIterator];
    /* The native iterator reads the value's length as it goes,
     * and the readback length below is the transformed members'
     * count, so collecting the stored members stands under a
     * guard the length getter answers natively inside; the
     * transformed members are cached, a value's members being
     * fixed at construction. */
    var unparsedCollecting = new NativeWeakSet();
    var unparsedReadback = new NativeWeakMap();
    function unparsedMembers(value) {
      if (typeof nativeUnparsedIterator !== 'function') {
        return arrayFrom(value);
      }
      var guarded = !stateHas(unparsedCollecting, value);
      if (guarded) stateAdd(unparsedCollecting, value);
      try {
        var iterator = callFn(nativeUnparsedIterator, value);
        var members = [];
        var step;
        while (!(step = iterator.next()).done) {
          pushItem(members, step.value);
        }
        return members;
      } finally {
        if (guarded) stateDelete(unparsedCollecting, value);
      }
    }
    function unparsedReadMembers(value) {
      var cached = stateGet(unparsedReadback, value);
      if (cached) return cached;
      var members = unrewriteUnparsedMembers(
        unparsedMembers(value));
      stateSet(unparsedReadback, value, members);
      return members;
    }

    /* How many parentheses a string member leaves open, or -1
     * where a string or comment opened in it is left for a
     * later member to close, or a parenthesis closes one an
     * earlier member opened. Such a member is a fragment of a
     * construct the variable references among the members
     * complete, and the scanner must not be handed it alone:
     * it reads a fragment of an address (the opening quote of
     * a url("...")) as a whole relative address. A member
     * leaving only parentheses open (image-set( standing
     * before a variable reference, a complete url() before
     * it) the scanner rewrites soundly apart from closing
     * each truncated function itself, so the closing
     * parentheses it adds - one per open parenthesis, at the
     * end - come back off below. */
    function cssFragmentDepth(text) {
      var depth = 0;
      var quote = null;
      for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (quote) {
          if (ch === '\\') i++;
          else if (ch === quote || ch === '\n' || ch === '\r' ||
              ch === '\f') quote = null;
          continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
          var commentEnd = indexOfOf(text, '*/', i + 2);
          if (commentEnd === -1) return -1;
          i = commentEnd + 1;
          continue;
        }
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth < 0) return -1;
        }
      }
      return quote ? -1 : depth;
    }

    /* A string member converted by convert (the scanner in
     * one direction or the other), its fragment shape kept. */
    function convertCssFragment(text, convert) {
      var depth = cssFragmentDepth(text);
      if (depth < 0) return text;
      var converted = convert(text);
      if (converted === text || depth === 0) return converted;
      var closing = stringRepeat(')', depth);
      return stringEndsWith(converted, closing)
        ? sliceOf(converted, 0, -depth) : text;
    }

    function isVarReference(member) {
      return !!(NativeCSSVariableReferenceValue &&
        isInstanceOf(member, NativeCSSVariableReferenceValue));
    }

    /* The members as one CSS text, a variable reference in
     * the var() form it serialises as, its fallback included:
     * the text the browser loads from once the references
     * stand in it, judged as a whole below. */
    function unparsedJoinedText(members) {
      return listJoin(listMap(members, function (m) {
        if (typeof m === 'string') return m;
        var text = 'var(' + m.variable;
        if (m.fallback) {
          text += ',' +
            unparsedJoinedText(unparsedMembers(m.fallback));
        }
        return text + ')';
      }), '');
    }

    /* Unparsed members as a write takes them. Every member a
     * string: judged on the joined text, so an address split
     * across members is rewritten too. A variable reference
     * among them: a string member is rewritten in its
     * fragment shape and one a string or comment leaves open
     * stands as written, a fallback's
     * members are rewritten the same way, and the joined
     * text is then judged whole through the scanner. A load
     * address the judging still finds in a form the rewriting
     * would convert - an address split by a variable
     * reference inside a string (image-set("https://...
     * naming the real address, the reference, then the
     * closing quote), a fallback string standing as an
     * image-set() option, an address complete in a fragment
     * no member rewrote - cannot be put in proxied form
     * without losing the reference, so the value is refused
     * with a TypeError instead of loading the real address
     * as written. The price is that such a value cannot be
     * constructed or written at all, a url() whose whole
     * address is a variable reference included, which a
     * StylePropertyMap write refuses natively in any case; a
     * variable reference standing as the image itself
     * (image-set(var(--x) 1x), the definition rewritten where
     * it is set) and a string split by a reference outside a
     * load position stand as written. A lone absolute-address
     * string split by a reference, written to a custom
     * property, is refused the same way: image-set(var())
     * would load it as written, and the all-string form is
     * the one the definition rewriting converts. */
    function rewriteUnparsedMembers(members, name) {
      if (listEvery(members, function (m) {
        return typeof m === 'string';
      })) {
        var joined = listJoin(members, '');
        var converted = rewriteCssText(joined);
        if (isCustomPropName(name)) {
          converted = rewriteCustomPropValue(converted);
        }
        return converted === joined ? members : [converted];
      }
      if (!listEvery(members, function (m) {
        return typeof m === 'string' || isVarReference(m);
      })) return members;
      var changed = false;
      var out = listMap(members, function (m) {
        if (typeof m === 'string') {
          var rewritten = convertCssFragment(m, rewriteCssText);
          if (rewritten !== m) changed = true;
          return rewritten;
        }
        if (!m.fallback) return m;
        var fallbackMembers = unparsedMembers(m.fallback);
        var fallbackOut = rewriteUnparsedMembers(
          fallbackMembers, null);
        if (fallbackOut === fallbackMembers) return m;
        changed = true;
        return new NativeCSSVariableReferenceValue(m.variable,
          new NativeCSSUnparsedValue(fallbackOut));
      });
      var text = unparsedJoinedText(out);
      var loadAddress = false;
      scanCss(text, null, 'judge', false, function (raw) {
        if (rewriteCssUrl(raw) !== null) loadAddress = true;
      });
      if (loadAddress ||
          (isCustomPropName(name) &&
            rewriteCustomPropValue(text) !== text)) {
        throw new NativeTypeError(
          'CSSUnparsedValue: a load address split by a ' +
          'variable reference cannot be rewritten');
      }
      return changed ? out : members;
    }

    /* Unparsed members read back: judged on the joined text where
     * every member is a string, so an address split across
     * members reads back whole, and member by member where a
     * variable reference stands among them, a fragment keeping
     * its shape for the reason cssFragmentDepth gives. */
    function unrewriteUnparsedMembers(members) {
      if (listEvery(members, function (m) {
        return typeof m === 'string';
      })) {
        var joined = listJoin(members, '');
        var converted = unrewriteCustomPropValue(
          unrewriteCssText(joined));
        return converted === joined ? members : [converted];
      }
      var changed = false;
      var out = listMap(members, function (m) {
        if (typeof m === 'string') {
          var real = convertCssFragment(m, unrewriteCssText);
          if (real !== m) changed = true;
          return real;
        }
        if (!isVarReference(m) || !m.fallback) return m;
        var fallbackMembers = unparsedMembers(m.fallback);
        var fallbackOut = unrewriteUnparsedMembers(fallbackMembers);
        if (fallbackOut === fallbackMembers) return m;
        changed = true;
        return new NativeCSSVariableReferenceValue(m.variable,
          nativeCssUnparsedValue
            ? nativeCssUnparsedValue(fallbackOut)
            : new NativeCSSUnparsedValue(fallbackOut));
      });
      return changed ? out : members;
    }

    /* A Typed OM value as a write takes it: a string, a
     * CSSUnparsedValue or any other CSSStyleValue naming the real
     * address - one read back from a computed map, say - stands
     * in proxied form in the declaration the browser holds, so
     * handing a read-back value into a map, a keyframe or a
     * declaration loads through the proxy as the original write
     * did. A value already in proxied form stands as it is.
     * A plain object or function value is converted once and
     * judged as the string it answers: left as it stands, the
     * native conversion would make it a string naming the
     * real address, unjudged. A primitive stands for the
     * native conversion, whose answer for it is fixed. */
    function rewriteStyleValue(name, value) {
      if (value && (typeof value === 'object' ||
            typeof value === 'function') &&
          !(NativeCSSUnparsedValue &&
            isInstanceOf(value, NativeCSSUnparsedValue)) &&
          !(NativeCSSStyleValue &&
            isInstanceOf(value, NativeCSSStyleValue))) {
        value = NativeString(value);
      }
      if (typeof value === 'string') {
        var text = rewriteCssText(value);
        return isCustomPropName(name)
          ? rewriteCustomPropValue(text) : text;
      }
      if (!value || typeof value !== 'object') return value;
      if (NativeCSSUnparsedValue &&
          isInstanceOf(value, NativeCSSUnparsedValue)) {
        var members = unparsedMembers(value);
        var rewrittenMembers =
          rewriteUnparsedMembers(members, name);
        return rewrittenMembers === members
          ? value : new NativeCSSUnparsedValue(rewrittenMembers);
      }
      if (NativeCSSStyleValue && isInstanceOf(value, NativeCSSStyleValue)) {
        var serialized = NativeString(value);
        var rewritten = rewriteCssText(serialized);
        if (isCustomPropName(name)) {
          rewritten = rewriteCustomPropValue(rewritten);
        }
        if (rewritten === serialized) return value;
        if (nativeCssStyleValueParse) {
          try {
            var parsed = nativeCssStyleValueParse(name, rewritten);
            if (parsed) return parsed;
          } catch (err) { /* the string form stands below */ }
        }
        return rewritten;
      }
      return value;
    }

    /* A Typed OM value read back: the real address again, as
     * getPropertyValue answers it, whatever property it stands
     * under - a computed or attribute map's get, getAll and
     * iteration, and a parse result alike. The value is rebuilt
     * in real form through the native parse, keeping its type; a
     * value whose serialisation the native parse refuses stands
     * as it was. An array of values (an iteration entry's) reads
     * back member by member. */
    function unrewriteStyleValue(name, value) {
      if (arrayIsArray(value)) {
        return listMap(value, function (entry) {
          return unrewriteStyleValue(name, entry);
        });
      }
      if (!value || typeof value !== 'object') return value;
      if (NativeCSSUnparsedValue &&
          isInstanceOf(value, NativeCSSUnparsedValue)) {
        var members = unparsedMembers(value);
        var converted = unrewriteUnparsedMembers(members);
        if (converted === members) return value;
        if (nativeCssUnparsedValue) {
          try {
            var made = nativeCssUnparsedValue(converted);
            if (made) return made;
          } catch (err) { /* the stored value stands below */ }
        }
        return value;
      }
      if (NativeCSSStyleValue && isInstanceOf(value, NativeCSSStyleValue)) {
        var serialized = NativeString(value);
        var real = unrewriteCssText(serialized);
        if (real === serialized) return value;
        if (nativeCssStyleValueParse) {
          try {
            var parsed = nativeCssStyleValueParse(name, real);
            if (parsed) return parsed;
          } catch (err) { /* the stored value stands below */ }
        }
        return value;
      }
      return value;
    }

    /* The base a sheet's relative addresses resolve against: its
     * own address, read back from proxied form when it stands in
     * one, or null for a constructed sheet (the document base). */
    function sheetBase(sheet) {
      try {
        var href = sheet && sheet.href;
        if (!href) return null;
        return unrewriteCssUrl(href) || href;
      } catch (err) {
        return null;
      }
    }

    function ruleBase(rule) {
      try {
        return sheetBase(rule && rule.parentStyleSheet);
      } catch (err) {
        return null;
      }
    }

    function declarationBase(decl) {
      try {
        return ruleBase(decl && decl.parentRule);
      } catch (err) {
        return null;
      }
    }

    /* Replaces obj[key] with a wrapper that rewrites the arguments
     * first. A rewrite failure is not swallowed into a native call
     * with the original arguments: that call would load the real
     * address as written. */
    function wrapCssMethod(obj, key, rewriteArgs) {
      if (!obj || typeof obj[key] !== 'function') return;
      var nativeFn = obj[key];
      installWrapper(obj, key, function () {
        var args = callFn(arraySlice, arguments);
        callFn(rewriteArgs, this, args);
        return applyFn(nativeFn, this, args);
      });
    }

    /* A constructor whose arguments are rewritten first, keeping
     * the native prototype and statics so instanceof and subclassing
     * answer as they did. */
    function wrapCssConstructor(name, rewriteArgs) {
      var Native = o[name];
      if (typeof Native !== 'function') return;
      function Wrapper() {
        if (!new.target) {
          throw new NativeTypeError("Failed to construct '" + name +
            "': Please use the 'new' operator.");
        }
        var args = callFn(arraySlice, arguments);
        callFn(rewriteArgs, this, args);
        return reflectConstruct(Native, args, new.target);
      }
      Wrapper.prototype = Native.prototype;
      /* The wrapper stands where the native constructor stands
       * in the chain (AnimationEffect for KeyframeEffect,
       * CSSStyleValue for CSSUnparsedValue), never on the
       * native constructor itself: Object.getPrototypeOf of
       * the wrapper would otherwise hand the native identity
       * over. Statics carry over as copies, as ApplePaySession
       * and PaymentRequest carry theirs. */
      try {
        objectSetPrototypeOf(Wrapper, objectGetPrototypeOf(Native));
      } catch (err) { /* the chain stands as it was */ }
      listForEach(objectGetOwnPropertyNames(Native), function (key) {
        if (key === 'prototype' || key === 'length' || key === 'name') return;
        try {
          objectDefineProperty(Wrapper, key,
            objectGetOwnPropertyDescriptor(Native, key));
        } catch (err) { /* ignore */ }
      });
      try {
        objectDefineProperty(Wrapper, 'name',
          { value: name, configurable: true });
        objectDefineProperty(Wrapper, 'length',
          { value: Native.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      try {
        o[name] = Wrapper;
      } catch (err) {
        try {
          objectDefineProperty(o, name,
            { value: Wrapper, writable: true, configurable: true });
        } catch (err2) { /* the native constructor stands */ }
      }
      if (o[name] === Wrapper) stampConstructor(Native, Wrapper);
    }

    /* ---- Web Animations keyframes ---------------------------------------- */
    /* Keyframe values are specified values the browser loads from
     * as written; commitStyles then writes them into the style
     * attribute. The caller's keyframes are copied, not mutated, so
     * the page reads its own values back from its own object. */
    function rewriteKeyframeValue(value, key) {
      var name = cssPropHyphen(key);
      var convert = function (entry) {
        return rewriteStyleValue(name, entry);
      };
      /* A sequence of values - an array, or any iterable
       * the native conversion takes as one - stands entry
       * by entry; a lone value stands converted as
       * rewriteStyleValue gives. */
      if (arrayIsArray(value) ||
          (value && typeof value === 'object' &&
            !(NativeCSSStyleValue &&
              isInstanceOf(value, NativeCSSStyleValue)) &&
            typeof value[symbolIterator] === 'function')) {
        return listMap(arrayFrom(value), function (entry) {
          return typeof entry === 'string' ||
            (entry && (typeof entry === 'object' ||
              typeof entry === 'function'))
            ? convert(entry) : entry;
        });
      }
      if (typeof value === 'string' ||
          (value && (typeof value === 'object' ||
            typeof value === 'function'))) {
        return convert(value);
      }
      return value;
    }

    function rewriteKeyframes(keyframes) {
      function copyFrame(frame) {
        if (!frame || typeof frame !== 'object') return frame;
        var copy = {};
        listForEach(objectKeys(frame), function (key) {
          copy[key] = key === 'easing' || key === 'composite'
            ? frame[key] : rewriteKeyframeValue(frame[key], key);
        });
        return copy;
      }
      if (arrayIsArray(keyframes) ||
          (keyframes && typeof keyframes === 'object' &&
            typeof keyframes[symbolIterator] === 'function')) {
        return listMap(arrayFrom(keyframes), copyFrame);
      }
      if (keyframes && typeof keyframes === 'object') {
        return copyFrame(keyframes);
      }
      return keyframes;
    }

    install(function () {
      wrapCssMethod(o.Element && o.Element.prototype, 'animate',
        function (args) { args[0] = rewriteKeyframes(args[0]); });
      wrapCssConstructor('KeyframeEffect', function (args) {
        args[1] = rewriteKeyframes(args[1]);
      });
      /* setKeyframes lives on KeyframeEffect.prototype; the
       * AnimationEffect name is wrapped too where a browser puts
       * it there, so neither spelling reaches the native setter
       * with a plain address. */
      wrapCssMethod(o.KeyframeEffect && o.KeyframeEffect.prototype,
        'setKeyframes',
        function (args) { args[0] = rewriteKeyframes(args[0]); });
      wrapCssMethod(o.AnimationEffect && o.AnimationEffect.prototype,
        'setKeyframes',
        function (args) { args[0] = rewriteKeyframes(args[0]); });
      /* Reading the keyframes back answers the values the
       * browser holds, which stand in proxied form; a computed
       * style reads back in real form, and so does this. */
      var keyframeProto = o.KeyframeEffect &&
        o.KeyframeEffect.prototype;
      if (keyframeProto &&
          typeof keyframeProto.getKeyframes === 'function') {
        var nativeGetKeyframes = keyframeProto.getKeyframes;
        installWrapper(keyframeProto, 'getKeyframes', function () {
          return listMap(callFn(nativeGetKeyframes, this), function (frame) {
            var copy = {};
            listForEach(objectKeys(frame), function (key) {
              var value = frame[key];
              copy[key] = typeof value === 'string'
                ? unrewriteCssText(value) : value;
            });
            return copy;
          });
        });
      }
    });

    /* ---- proxied addresses in presented text ---------------------------- */
    /* A worklet load failure and a ReportingObserver report name
     * the address the browser holds, in proxied form. The page
     * is handed the real address it named, as a worker error's
     * filename and a performance entry already are. */
    function scrubProxiedUrls(text) {
      if (typeof text !== 'string' || !framePrefix ||
          indexOfOf(text, framePrefix) === -1) return text;
      return stringReplace(text, /https?:\/\/[^\s)]+/g, function (match) {
        try {
          var real = decodeProxied(match);
          return real ? real.href : match;
        } catch (err) {
          return match;
        }
      });
    }

    /* XMLSerializer serialises the document as the browser
     * holds it: every destination in proxied form, the
     * scramjet-attr-* originals beside them, a script's text
     * rewritten. The page is handed the markup it wrote, as
     * innerHTML readback hands it: an original the stash
     * names stands restored (a relative address as written,
     * a taken-off sandbox / nonce / ping beside the emptied
     * integrity), a destination with no stash stands in real
     * form, and no stash rides along. The scrub stands on a
     * clone the browser loads nothing from - an element or
     * fragment imported into an inert document, a document
     * cloned whole (its XML declaration, which the clone
     * drops, put back) - so putting the real address back
     * fetches nothing, and the serialisation itself is the
     * native one, namespaces, attribute order, void
     * elements, raw text, comments and CDATA as they stand. */
    function xmlScrubAttrValue(name, value) {
      if (name === 'srcset' || name === 'imagesrcset') {
        return realUrlInSrcset(value);
      }
      if (INSERT_CSS_ATTRS[name]) return unrewriteCssText(value);
      if (name === 'values' || name === 'to' ||
          name === 'from' || name === 'by') {
        return listJoin(listMap(stringSplit(value, ';'), function (part) {
          return realUrlInText(part, true);
        }), ';');
      }
      return realUrlInText(value, true);
    }
    function xmlRawText(el) {
      var text = '';
      var kids = childNodesOf(el) || [];
      for (var i = 0; i < kids.length; i++) {
        var type = nodeTypeOf(kids[i]);
        if (type === 3 || type === 4) {
          text += nodeDataOf(kids[i]) || '';
        }
      }
      return text;
    }
    function xmlSetText(el, text) {
      var kids = childNodesOf(el) || [];
      var first = null;
      for (var i = 0; i < kids.length; i++) {
        var type = nodeTypeOf(kids[i]);
        if (type === 3 || type === 4) {
          if (!first) first = kids[i];
          else if (nativeSetNodeData) {
            nativeSetNodeData(kids[i], '');
          }
        }
      }
      if (first && nativeSetNodeData) {
        nativeSetNodeData(first, text);
      } else if (!first && text && nativeAppendChild) {
        var owner = ownerDocumentOf(el);
        if (owner) {
          nativeAppendChild(el,
            callFn(nativeCreateTextNode, owner, text));
        }
      }
    }
    function xmlScrubElement(el) {
      var names = nativeAttrNames ? nativeAttrNames(el) : null;
      if (!names) {
        if (!el.attributes) return;
        names = [];
        for (var i = 0; i < el.attributes.length; i++) {
          pushItem(names, el.attributes[i].name);
        }
      }
      var get = function (name) {
        return nativeGetAttr
          ? nativeGetAttr(el, name) : callFn(getAttr, el, name);
      };
      var set = function (name, value) {
        if (nativeSetAttr) nativeSetAttr(el, name, value);
        else callFn(setAttr, el, name, value);
      };
      var remove = function (name) {
        if (nativeRemoveAttr) nativeRemoveAttr(el, name);
        else callFn(removeAttr, el, name);
      };
      var stash = {};
      var scriptSource = null;
      var usedPrefixes = {};
      listForEach(names, function (name) {
        if (indexOfOf(name, 'scramjet-attr-') !== 0 &&
            indexOfOf(name, 'xmlns:') !== 0 &&
            indexOfOf(name, ':') !== -1) {
          usedPrefixes[sliceOf(name, 0, indexOfOf(name, ':'))] = true;
        }
      });
      listForEach(names, function (name) {
        if (indexOfOf(name, 'scramjet-attr-') === 0) {
          var original = stashDecode(get(name));
          var target = sliceOf(name, 'scramjet-attr-'.length);
          if (target === 'script-source-src') {
            scriptSource = original;
          } else {
            stash[target] = original;
          }
          remove(name);
        } else if (indexOfOf(name, 'xmlns:scramjet-attr-') === 0 &&
            !usedPrefixes[sliceOf(name, 'xmlns:'.length)]) {
          remove(name);
        }
      });
      listForEach(names, function (name) {
        if (indexOfOf(name, 'scramjet-attr-') === 0 ||
            indexOfOf(name, 'xmlns:scramjet-attr-') === 0) return;
        var value = get(name);
        if (typeof value !== 'string') return;
        var real = null;
        if (callFn(hasOwnPropertyFn, stash, name)) {
          real = stash[name];
          delete stash[name];
        } else if (indexOfOf(value, '/sj/') !== -1) {
          real = xmlScrubAttrValue(stringToLowerCase(name), value);
        }
        if (real !== null && real !== value) set(name, real);
      });
      listForEach(objectKeys(stash), function (name) {
        set(name, stash[name]);
      });
      if (localNameOf(el) === 'script') {
        if (scriptSource !== null) {
          xmlSetText(el, scriptSource);
        } else if (indexOfOf(xmlRawText(el), '/sj/') !== -1) {
          xmlSetText(el, realUrlInText(xmlRawText(el), true));
        }
      } else if (localNameOf(el) === 'style' &&
          indexOfOf(xmlRawText(el), '/sj/') !== -1) {
        xmlSetText(el, unrewriteCssText(xmlRawText(el)));
      }
    }
    function xmlScrubTree(root) {
      var stack = [root];
      while (stack.length) {
        var node = listPop(stack);
        if (!node) continue;
        var type = nodeTypeOf(node);
        if (type === 1) xmlScrubElement(node);
        else if (type === 7 && nativeSetNodeData &&
            typeof nodeDataOf(node) === 'string' &&
            indexOfOf(nodeDataOf(node), '/sj/') !== -1) {
          nativeSetNodeData(node,
            realUrlInText(nodeDataOf(node), true));
        }
        var kids = childNodesOf(node) || [];
        for (var i = kids.length - 1; i >= 0; i--) {
          pushItem(stack, kids[i]);
        }
        var tplContent = type === 1 &&
            localNameOf(node) === 'template'
          ? templateContentOf(node) : null;
        if (tplContent) {
          var tplKids = childNodesOf(tplContent) || [];
          for (var j = tplKids.length - 1; j >= 0; j--) {
            pushItem(stack, tplKids[j]);
          }
        }
      }
    }
    var xmlInertDocument = null;
    install(function () {
      var proto = o.XMLSerializer && o.XMLSerializer.prototype;
      if (!proto ||
          typeof proto.serializeToString !== 'function') return;
      var nativeSerialize = proto.serializeToString;
      var nativeXmlVersion = shapeGetter(
        'Document.prototype.xmlVersion', o.Document.prototype,
        'xmlVersion');
      var nativeXmlEncoding = shapeGetter(
        'Document.prototype.xmlEncoding', o.Document.prototype,
        'xmlEncoding');
      var nativeXmlStandalone = shapeGetter(
        'Document.prototype.xmlStandalone', o.Document.prototype,
        'xmlStandalone');
      installWrapper(proto, 'serializeToString', function (node) {
        if (!node || typeof node !== 'object' ||
            typeof nodeTypeOf(node) !== 'number') {
          return callFn(nativeSerialize, this, node);
        }
        var type = nodeTypeOf(node);
        if (type === 2) {
          var attrValue = callFn(nativeSerialize, this, node);
          var attrName = attrNameOf(node);
          if (typeof attrName === 'string' &&
              indexOfOf(attrName, 'scramjet-attr-') === 0) {
            return stashDecode(attrValue);
          }
          var ownerElement = ownerElementOf(node);
          if (ownerElement && nativeGetAttr &&
              typeof attrName === 'string') {
            var stashValue = nativeGetAttr(ownerElement,
              'scramjet-attr-' + attrName);
            if (stashValue !== null) return stashDecode(stashValue);
          }
          return typeof attrValue === 'string' &&
              indexOfOf(attrValue, '/sj/') !== -1
            ? xmlScrubAttrValue(
                stringToLowerCase(
                  NativeString(attrLocalNameOf(node) || '')),
                attrValue)
            : attrValue;
        }
        if (type === 7) {
          return realUrlInText(
            callFn(nativeSerialize, this, node), true);
        }
        var parentElement = (type === 3 || type === 4)
          ? parentElementOf(node) : null;
        if (parentElement &&
            (localNameOf(parentElement) === 'script' ||
             localNameOf(parentElement) === 'style')) {
          /* A script or style text node serialised alone
           * stands as its element's scrubbed text stands. */
          if (!xmlInertDocument) {
            xmlInertDocument = callFn(nativeCreateHTMLDocument,
              nativeImplementation, '');
          }
          var parentClone = callFn(nativeImportNode, xmlInertDocument,
            parentElement, true);
          xmlScrubTree(parentClone);
          var index = callFn(arrayIndexOf,
            childNodesOf(parentElement), node);
          var childClone = (childNodesOf(parentClone) || [])[index];
          var childType = childClone && nodeTypeOf(childClone);
          if (childType === 3 || childType === 4) {
            return callFn(nativeSerialize, this, childClone);
          }
          return callFn(nativeSerialize, this, node);
        }
        if (type !== 1 && type !== 9 && type !== 11) {
          return callFn(nativeSerialize, this, node);
        }
        var clone;
        var declaration = '';
        if (type === 9) {
          clone = callFn(nativeCloneNode, node, true);
          var xmlVersion = null;
          var xmlEncoding = null;
          var xmlStandalone = false;
          try {
            xmlVersion = callFn(nativeXmlVersion, node);
            xmlEncoding = callFn(nativeXmlEncoding, node);
            xmlStandalone = callFn(nativeXmlStandalone, node);
          } catch (err) { /* no declaration stands */ }
          if (xmlVersion) {
            declaration = '<?xml version="' + xmlVersion + '"' +
              (xmlEncoding
                ? ' encoding="' + xmlEncoding + '"' : '') +
              (xmlStandalone ? ' standalone="yes"' : '') +
              '?>';
          }
        } else {
          if (!xmlInertDocument) {
            xmlInertDocument = callFn(nativeCreateHTMLDocument,
              nativeImplementation, '');
          }
          if (type === 11) {
            clone = callFn(nativeCreateDocumentFragment, xmlInertDocument);
            var nodeKids = childNodesOf(node) || [];
            for (var i = 0; i < nodeKids.length; i++) {
              var imported = callFn(nativeImportNode,
                xmlInertDocument, nodeKids[i], true);
              if (nativeAppendChild) {
                nativeAppendChild(clone, imported);
              } else {
                callFn(nativeAppendChildFn, clone, imported);
              }
            }
          } else {
            clone = callFn(nativeImportNode, xmlInertDocument,
              node, true);
          }
        }
        xmlScrubTree(clone);
        var text = callFn(nativeSerialize, this, clone);
        return declaration && indexOfOf(text, '<?xml ') !== 0
          ? declaration + text : text;
      });
    });

    install(function () {
      var workletProto = o.Worklet && o.Worklet.prototype;
      if (!workletProto ||
          typeof workletProto.addModule !== 'function') return;
      var nativeAddModule = workletProto.addModule;
      installWrapper(workletProto, 'addModule', function () {
        var result;
        try {
          result = applyFn(nativeAddModule, this, arguments);
        } catch (err) {
          result = promiseReject(err);
        }
        return promiseThen(promiseResolve(result), null, function (err) {
          var message = scrubProxiedUrls(
            NativeString((err && err.message) || err));
          if (err && message === err.message) throw err;
          var name = (err && err.name) || 'AbortError';
          if (typeof NativeDOMException === 'function') {
            throw new NativeDOMException(message, name);
          }
          var scrubbed = new NativeError(message);
          scrubbed.name = name;
          throw scrubbed;
        });
      });
    });

    install(function () {
      var Native = o.ReportingObserver;
      if (typeof Native !== 'function') return;
      function scrubReport(report) {
        var body = null;
        if (report.body && typeof report.body === 'object') {
          body = {};
          listForEach(objectKeys(report.body), function (key) {
            var value = report.body[key];
            body[key] = typeof value === 'string'
              ? scrubProxiedUrls(value) : value;
          });
        }
        return {
          type: report.type,
          url: scrubProxiedUrls(report.url),
          body: body
        };
      }
      function ReportingObserver(callback, options) {
        if (!new.target) {
          throw new NativeTypeError(
            "Failed to construct 'ReportingObserver': " +
            "Please use the 'new' operator.");
        }
        var wrapped = typeof callback === 'function'
          ? function (reports, observer) {
              return callFn(callback, this,
                listMap(reports, scrubReport), observer);
            }
          : callback;
        return reflectConstruct(Native, [wrapped, options],
          new.target);
      }
      ReportingObserver.prototype = Native.prototype;
      /* As wrapCssConstructor: the chain stands where the
       * native constructor's stands, statics copied, so
       * Object.getPrototypeOf hands no native identity over. */
      try {
        objectSetPrototypeOf(ReportingObserver,
          objectGetPrototypeOf(Native));
      } catch (err) { /* the chain stands as it was */ }
      listForEach(objectGetOwnPropertyNames(Native), function (key) {
        if (key === 'prototype' || key === 'length' || key === 'name') return;
        try {
          objectDefineProperty(ReportingObserver, key,
            objectGetOwnPropertyDescriptor(Native, key));
        } catch (err) { /* ignore */ }
      });
      try {
        objectDefineProperty(ReportingObserver, 'name',
          { value: 'ReportingObserver', configurable: true });
        objectDefineProperty(ReportingObserver, 'length',
          { value: Native.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      var nativeTakeRecords = Native.prototype.takeRecords;
      if (typeof nativeTakeRecords === 'function') {
        installWrapper(Native.prototype, 'takeRecords',
          function () {
            return listMap(callFn(nativeTakeRecords, this), scrubReport);
          });
      }
      try {
        o.ReportingObserver = ReportingObserver;
      } catch (err) {
        try {
          objectDefineProperty(o, 'ReportingObserver', {
            value: ReportingObserver,
            writable: true, configurable: true
          });
        } catch (err2) { /* the native constructor stands */ }
      }
      if (o.ReportingObserver === ReportingObserver) {
        stampConstructor(Native, ReportingObserver);
      }
    });

    /* Performance entries name the addresses the browser holds:
     * the vendor patch unrewrites PerformanceEntry.prototype.name
     * alone, so an element timing or largest-contentful-paint
     * entry's url, a long task attribution's containerSrc and a
     * long animation frame script's sourceURL / invoker stand in
     * proxied form, app origin and all, and the attribution's
     * containerName is the tab frame's internal name where the
     * container is this document. The getters are wrapped where
     * they stand, so every route to an entry - getEntries and
     * its kin, a PerformanceObserver callback, buffered entries,
     * takeRecords - answers the real address from the native
     * entry itself, identity and shape kept; each subclass's
     * toJSON, which reads the held values past the getters, is
     * scrubbed on the object it returns, the name the vendor
     * getter already unrewrites included. A container name the
     * page gave its frame stands; the internal names - a
     * minted name, this frame's or a child frame's, and the
     * tab frame's yoroxy-<id>-<hex> form - read as the judged
     * name, empty where the page named none. A soft-navigation entry carries no url of its
     * own (its name is the address, unrewritten by the vendor),
     * and a layout-shift source names a node, not an address. */
    install(function () {
      function unrewriteEntryUrl(value) {
        if (typeof value !== 'string') return value;
        var real = realUrlInText(value, true);
        if (real !== value) return real;
        /* An address on the app origin in no proxied form is
         * the machinery's own - a controller host frame's task
         * attributed here names its internal document - and
         * reads empty, as a top-level document's own container
         * does. A site standing on the app origin itself keeps
         * its addresses. */
        try {
          var parsed = new NativeURL(value);
          var app = getLocation(o).origin;
          var here = currentRealUrl();
          if (app && parsed.origin === app &&
              (!here || here.origin !== app)) return '';
        } catch (err) { /* no address to judge */ }
        return value;
      }
      function judgedContainerName(value) {
        if (typeof value !== 'string') return value;
        if (boot.mintedFrameName && value === boot.mintedFrameName) {
          return boot.initialWindowName || '';
        }
        if (regexpTest(/^yoroxy-.+-[0-9a-f]{8,12}$/, value)) return '';
        if (boot.isMintedFrameName &&
            callHost(boot.isMintedFrameName, null, [value])) {
          return '';
        }
        return value;
      }
      function scrubEntryJson(json) {
        if (!json || typeof json !== 'object') return json;
        var proto = objectGetPrototypeOf(json);
        if (proto !== nativeObjectPrototype && proto !== null) return json;
        listForEach(['name', 'url', 'containerSrc', 'sourceURL', 'invoker'], function (key) {
            if (typeof json[key] === 'string') {
              json[key] = unrewriteEntryUrl(json[key]);
            }
          });
        if (typeof json.containerName === 'string') {
          json.containerName = judgedContainerName(json.containerName);
        }
        listForEach(['attribution', 'scripts'], function (key) {
          if (arrayIsArray(json[key])) {
            /* The nested values stand as the native entries
             * themselves, not plain objects: their own toJSON,
             * wrapped above, answers the scrubbed plain form. */
            json[key] = listMap(json[key], function (item) {
              if (!item || typeof item !== 'object') return item;
              var itemProto = objectGetPrototypeOf(item);
              if (itemProto === nativeObjectPrototype ||
                  itemProto === null) {
                return scrubEntryJson(item);
              }
              return typeof item.toJSON === 'function'
                ? scrubEntryJson(item.toJSON()) : item;
            });
          }
        });
        return json;
      }
      function wrapEntryGetter(ctorName, prop, scrub) {
        var ctor = o[ctorName];
        if (typeof ctor !== 'function' || !ctor.prototype) return;
        var desc = objectGetOwnPropertyDescriptor(ctor.prototype, prop);
        if (!desc || typeof desc.get !== 'function') return;
        var nativeGet = desc.get;
        try {
          objectDefineProperty(ctor.prototype, prop, {
            get: function () { return scrub(callFn(nativeGet, this)); },
            enumerable: desc.enumerable,
            configurable: true
          });
        } catch (err) { /* the held form stands */ }
      }
      wrapEntryGetter('PerformanceElementTiming', 'url',
        unrewriteEntryUrl);
      wrapEntryGetter('LargestContentfulPaint', 'url',
        unrewriteEntryUrl);
      wrapEntryGetter('TaskAttributionTiming', 'containerSrc',
        unrewriteEntryUrl);
      wrapEntryGetter('TaskAttributionTiming', 'containerName',
        judgedContainerName);
      wrapEntryGetter('PerformanceScriptTiming', 'sourceURL',
        unrewriteEntryUrl);
      wrapEntryGetter('PerformanceScriptTiming', 'invoker',
        unrewriteEntryUrl);
      listForEach(['PerformanceEntry', 'PerformanceResourceTiming',
        'PerformanceNavigationTiming', 'PerformancePaintTiming',
        'PerformanceEventTiming', 'PerformanceMark',
        'PerformanceMeasure', 'PerformanceElementTiming',
        'LargestContentfulPaint', 'PerformanceLongTaskTiming',
        'TaskAttributionTiming',
        'PerformanceLongAnimationFrameTiming',
        'PerformanceScriptTiming', 'LayoutShift',
        'PerformanceSoftNavigation', 'VisibilityStateEntry'], function (ctorName) {
          var ctor = o[ctorName];
          if (typeof ctor !== 'function' || !ctor.prototype ||
              typeof ctor.prototype.toJSON !== 'function') return;
          var nativeToJson = ctor.prototype.toJSON;
          installWrapper(ctor.prototype, 'toJSON', function () {
            return scrubEntryJson(callFn(nativeToJson, this));
          });
        });
    });

    /* ---- CSSOM rule entry points ------------------------------------------ */
    /* CSSStyleSheet insertRule / replace / replaceSync are the
     * vendor rewriter's; addRule, a grouping rule's insertRule and
     * a keyframes rule's appendRule are not. */
    install(function () {
      wrapCssMethod(o.CSSStyleSheet && o.CSSStyleSheet.prototype,
        'addRule', function (args) {
          if (args.length > 0) {
            args[0] = judgedObjectString(args[0]);
          }
          if (args.length > 1) {
            args[1] = rewriteCssText(
              judgedObjectString(args[1]), sheetBase(this));
          }
        });
      wrapCssMethod(o.CSSGroupingRule && o.CSSGroupingRule.prototype,
        'insertRule', function (args) {
          if (args.length > 0) {
            args[0] = rewriteCssText(
              judgedObjectString(args[0]), ruleBase(this));
          }
        });
      wrapCssMethod(o.CSSKeyframesRule && o.CSSKeyframesRule.prototype,
        'appendRule', function (args) {
          if (args.length > 0) {
            args[0] = rewriteCssText(
              judgedObjectString(args[0]), ruleBase(this));
          }
        });
    });

    /* ---- declarations: element and rule style ----------------------------- */
    /* The properties whose values carry a load target, as
     * accessors on CSSStyleDeclaration.prototype: a backstop for
     * a declaration reached without the proxy below (a computed
     * declaration, whose native setProperty then throws as a
     * browser's does, or the prototype setter called directly).
     * The value is
     * stored through the native setProperty, not the
     * vendor-hooked one, so a fragment-only reference and a
     * string that merely mentions url() stand as written instead
     * of being rewritten a second time by the vendor regex. */
    var CSS_URL_PROPERTIES = {
      background: 'background',
      backgroundImage: 'background-image',
      borderImage: 'border-image',
      borderImageSource: 'border-image-source',
      listStyle: 'list-style',
      listStyleImage: 'list-style-image',
      content: 'content',
      cursor: 'cursor',
      src: 'src',
      mask: 'mask',
      maskImage: 'mask-image',
      maskBorder: 'mask-border',
      maskBorderSource: 'mask-border-source',
      WebkitMask: '-webkit-mask',
      WebkitMaskImage: '-webkit-mask-image',
      shapeOutside: 'shape-outside',
      clipPath: 'clip-path',
      filter: 'filter',
      fill: 'fill',
      stroke: 'stroke',
      marker: 'marker',
      markerStart: 'marker-start',
      markerMid: 'marker-mid',
      markerEnd: 'marker-end',
      offsetPath: 'offset-path',
      offset: 'offset',
      backdropFilter: 'backdrop-filter',
      webkitBackdropFilter: '-webkit-backdrop-filter',
      webkitBoxReflect: '-webkit-box-reflect',
      webkitMaskBoxImage: '-webkit-mask-box-image',
      webkitMaskBoxImageSource: '-webkit-mask-box-image-source',
      webkitBorderImage: '-webkit-border-image'
    };

    install(function () {
      var proto = o.CSSStyleDeclaration &&
        o.CSSStyleDeclaration.prototype;
      if (!proto) return;
      listForEach(objectKeys(CSS_URL_PROPERTIES), function (prop) {
        var hyphen = CSS_URL_PROPERTIES[prop];
        try {
          objectDefineProperty(proto, prop, {
            configurable: true,
            enumerable: true,
            get: function () {
              var value = nativeCssGetPropertyValue
                ? nativeCssGetPropertyValue(this, hyphen)
                : this.getPropertyValue(hyphen);
              return unrewriteCssText(value);
            },
            set: function (value) {
              if (typeof value === 'symbol') {
                throw new NativeTypeError(
                  'Failed to convert value to a string.');
              }
              var text = rewriteCssText(
                value == null ? '' : NativeString(value),
                declarationBase(this));
              if (nativeCssSetProperty) {
                nativeCssSetProperty(this, hyphen, text);
              } else {
                this.setProperty(hyphen, text);
              }
            }
          });
        } catch (err) { /* this property stays as it was */ }
      });
      /* setProperty itself is the vendor rewriter's, and it
       * judges a custom property by the name as written: a
       * name that is no string stands judged as no custom
       * property, and the native conversion then makes it
       * one, storing a lone-string address as written. The
       * name and the value are therefore converted once
       * here, in the native order, and the vendor rewriter
       * judges the strings the native call will store. A
       * primitive value stands as written: null removes the
       * property, and no primitive conversion answers
       * differently a second time. */
      wrapCssMethod(proto, 'setProperty', function (args) {
        if (args.length > 0) args[0] = judgedObjectString(args[0]);
        if (args.length > 1) args[1] = judgedObjectString(args[1]);
      });
    });

    /* A declaration value as it may be assigned: a string is
     * rewritten. A value of another type is judged on its
     * string form, the form the browser would store and load:
     * under a name the declaration itself carries (a property,
     * its hyphen form or an alias, where the browser stores
     * the string form) and as a whole declaration text (no
     * name given, where the native setter stores the string
     * form), the judged string stands, so a toString that
     * answers differently when the browser asks cannot put a
     * real address past the judging. Under any other name the
     * value is the page's own expando and stands as assigned,
     * identity included; the price is that reassigning an
     * expando object under the same name stores its string
     * form, the name standing on the declaration by then. */
    function rewriteDeclarationValue(value, base, prop, target) {
      if (typeof value === 'string') {
        return value === '' ? value : rewriteCssText(value, base);
      }
      if (!value || (typeof value !== 'object' &&
          typeof value !== 'function')) return value;
      var text = NativeString(value);
      var rewritten = rewriteCssText(text, base);
      if (rewritten !== text) return rewritten;
      return prop === undefined || (target && prop in target)
        ? text : value;
    }

    /* A style declaration proxied the way the vendor rewriter
     * proxies an HTMLElement's, for the assignments it does
     * not reach: an HTMLElement's own declaration (the vendor
     * proxy this wraps rewrites string assignments only and
     * forwards defineProperty to the declaration, so a
     * non-string value or a descriptor value naming the real
     * address was stored and loaded as written), a rule's (a
     * style rule, a keyframe, a @font-face, a @page and its
     * margin rules, a @position-try) and an SVG or MathML
     * element's. Every assignment is rewritten whatever name
     * it stands under - the hyphen form, a vendor alias, a
     * property the table above does not name - because the
     * browser stores a load target under all of them; a name
     * table is what missed those forms. Object.defineProperty
     * with a value stores the same way in Chromium, so a
     * descriptor's value is rewritten too, a cssText
     * descriptor included: defineProperty does not pass the
     * vendor cssText trap an assignment passes. A string read
     * is read back in real form, and methods run on the
     * declaration itself. A cssText assignment crosses this
     * rewriter first, as a defineProperty value does: through
     * the vendor trap alone, a deeply nested value (a var()
     * fallback chain thousands deep around a url()) is stored
     * and the recursion overflows later, off the assignment's
     * stack, where no page code can catch it and the tab
     * stands wedged; through this scanner the same value
     * overflows here, synchronously, as a background
     * assignment of it does, and nothing is stored.
     * A string assignment on an HTMLElement crosses both
     * rewriters either way, and a proxied address stands in
     * the second, so it is rewritten once in effect. */
    var styleProxies = new NativeWeakMap();
    var styleDeclByProxy = new NativeWeakMap();
    /* The method a declaration answers, held so identity
     * stands as a native declaration's does: the same
     * function on every read of one declaration, and for a
     * prototype method the same across declarations (a
     * computed declaration is a fresh object per call, its
     * methods the prototype's). A method standing on the
     * prototype chain is wrapped once per function, the
     * wrapper resolving its receiver through
     * styleDeclByProxy, so an extracted method still meets
     * the native brand check. The vendor proxy under an
     * HTMLElement's declaration answers a fresh function
     * per read, standing on no prototype; those wrappers
     * are held per declaration and property and call the
     * function first read, so a page replacing a prototype
     * method after that stands bypassed for this
     * declaration, as a captured native stands elsewhere in
     * the patch. A function the page stored on the
     * declaration itself stands as stored. */
    var nativeStyleDeclProto = o.CSSStyleDeclaration &&
      o.CSSStyleDeclaration.prototype;
    var styleMethods = new NativeWeakMap();
    var styleSharedMethods = new NativeWeakMap();
    function styleMethodWrapper(value, prop) {
      return facadeFunction(function () {
        var decl = stateGet(styleDeclByProxy, this) || this;
        return applyFn(value, decl, arguments);
      }, typeof prop === 'string' ? prop : undefined);
    }
    function styleProxy(decl) {
      if (!decl || typeof decl !== 'object') return decl;
      var existing = stateGet(styleProxies, decl);
      if (existing) return existing;
      var proxy = new NativeProxy(decl, {
        get: function (target, prop) {
          /* An expando the page stored as a non-string stands
           * as stored: the vendor proxy's get reads a name the
           * declaration does not carry through its CSS
           * unrewriter, which answers the string form. A
           * stored CSS value is a string, so a non-string own
           * value is the page's own. */
          if (typeof prop === 'string' &&
              !(nativeStyleDeclProto &&
                prop in nativeStyleDeclProto)) {
            var own = objectGetOwnPropertyDescriptor(target, prop);
            if (own && 'value' in own &&
                typeof own.value !== 'string') return own.value;
          }
          var value = reflectGet(target, prop, target);
          if (typeof value === 'function') {
            var ownDesc =
              objectGetOwnPropertyDescriptor(target, prop);
            if (ownDesc && ownDesc.value === value) return value;
            var onPrototype = false;
            var proto = objectGetPrototypeOf(target);
            for (var depth = 0; proto && depth < 10; depth++) {
              var protoDesc =
                objectGetOwnPropertyDescriptor(proto, prop);
              if (protoDesc) {
                onPrototype = protoDesc.value === value;
                break;
              }
              proto = objectGetPrototypeOf(proto);
            }
            if (onPrototype) {
              var shared = stateGet(styleSharedMethods, value);
              if (!shared) {
                shared = styleMethodWrapper(value, prop);
                stateSet(styleSharedMethods, value, shared);
              }
              return shared;
            }
            var methods = stateGet(styleMethods, target);
            if (!methods) {
              methods = new NativeMap();
              stateSet(styleMethods, target, methods);
            }
            var entry = stateGet(methods, prop);
            if (!entry) {
              entry = styleMethodWrapper(value, prop);
              stateSet(methods, prop, entry);
            }
            return entry;
          }
          if (typeof prop !== 'string' ||
              typeof value !== 'string') return value;
          return unrewriteCssText(value);
        },
        set: function (target, prop, value) {
          if (typeof prop === 'string') {
            if (prop === 'cssText' && typeof value === 'symbol') {
              throw new NativeTypeError(
                'Failed to convert value to a string.');
            }
            value = prop === 'cssText'
              ? rewriteDeclarationValue(value,
                  declarationBase(target))
              : rewriteDeclarationValue(value,
                  declarationBase(target), prop, target);
          }
          return reflectSet(target, prop, value, target);
        },
        /* A declaration's own properties stand as data
         * properties holding the proxied form (backdropFilter
         * and its kin, which no prototype accessor covers), so a
         * descriptor read answers the real address as a plain
         * read does. */
        getOwnPropertyDescriptor: function (target, prop) {
          var descriptor =
            reflectGetOwnPropertyDescriptor(target, prop);
          if (!descriptor || !descriptor.configurable ||
              !('value' in descriptor) ||
              typeof descriptor.value !== 'string') {
            return descriptor;
          }
          var real = unrewriteCssText(descriptor.value);
          if (real === descriptor.value) return descriptor;
          var copy = {};
          listForEach(objectKeys(descriptor), function (key) {
            copy[key] = descriptor[key];
          });
          copy.value = real;
          return copy;
        },
        defineProperty: function (target, prop, descriptor) {
          if (typeof prop === 'string' &&
              descriptor && 'value' in descriptor) {
            var value = prop === 'cssText'
              ? rewriteDeclarationValue(descriptor.value,
                  declarationBase(target))
              : rewriteDeclarationValue(descriptor.value,
                  declarationBase(target), prop, target);
            if (value !== descriptor.value) {
              var copy = {};
              listForEach(objectKeys(descriptor), function (key) {
                copy[key] = descriptor[key];
              });
              copy.value = value;
              descriptor = copy;
            }
          }
          return reflectDefineProperty(target, prop, descriptor);
        }
      });
      stateSet(styleProxies, decl, proxy);
      stateSet(styleDeclByProxy, proxy, decl);
      return proxy;
    }

    /* An element's declaration, proxied on the way out. For
     * an HTMLElement the native getter is the vendor trap's
     * and hands back the vendor proxy, so this proxy stands
     * outside it and the assignments the vendor proxy passes
     * through - a non-string value, a descriptor value - are
     * rewritten before they reach it. The setter takes the
     * whole declaration text and is rewritten as one. */
    install(function () {
      listForEach(['HTMLElement', 'SVGElement', 'MathMLElement'], function (name) {
          var ctor = o[name];
          var proto = ctor && ctor.prototype;
          if (!proto) return;
          var desc = objectGetOwnPropertyDescriptor(proto, 'style');
          if (!desc || typeof desc.get !== 'function' ||
              !desc.configurable) return;
          var nativeGet = desc.get;
          var nativeSet = desc.set;
          try {
            objectDefineProperty(proto, 'style', {
              configurable: true,
              enumerable: desc.enumerable,
              get: function () {
                return styleProxy(callFn(nativeGet, this));
              },
              set: function (value) {
                if (!nativeSet) return;
                callFn(nativeSet, this, rewriteDeclarationValue(value));
              }
            });
          } catch (err) { /* this element's style stays native */ }
        });
    });

    /* A rule's declaration, proxied on the way out. The rule
     * constructors are read off the global object rather than
     * named: which of them carry a style declaration differs
     * by engine (CSSMarginRule stands in Chromium and not in
     * Firefox; a @font-face style setter stands in Firefox and
     * not in Chromium), and a rule type added later stands
     * covered by the same shape. Only an own style descriptor
     * is wrapped; an inherited one stands wrapped on the class
     * that defines it. The setter, where the browser has one,
     * takes the whole declaration text and is rewritten
     * against the sheet's base. */
    install(function () {
      var wrapped = new NativeSet();
      listForEach(objectGetOwnPropertyNames(o), function (name) {
        if (!regexpTest(/^CSS.*Rule$/, name)) return;
        var ctor = o[name];
        var proto = ctor && ctor.prototype;
        if (!proto || stateHas(wrapped, proto)) return;
        var desc = objectGetOwnPropertyDescriptor(proto, 'style');
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        stateAdd(wrapped, proto);
        var nativeGet = desc.get;
        var nativeSet = desc.set;
        var wrappedDesc = {
          configurable: true,
          enumerable: desc.enumerable,
          get: facadeFunction(function () {
            return styleProxy(callFn(nativeGet, this));
          }, 'get style')
        };
        if (typeof nativeSet === 'function') {
          wrappedDesc.set = facadeFunction(function (value) {
            callFn(nativeSet, this,
              rewriteDeclarationValue(value, ruleBase(this)));
          }, 'set style');
        }
        try {
          objectDefineProperty(proto, 'style', wrappedDesc);
        } catch (err) { /* this rule's declaration stays native */ }
      });
    });

    /* A computed declaration, proxied the same way: it is the
     * one declaration a page reaches without the proxy above,
     * and its camelCase reads (backdropFilter,
     * webkitBoxReflect, webkitMaskBoxImageSource and every
     * other property the prototype table does not name) stood
     * in proxied form while getPropertyValue and the inline
     * reads answered the real address. Through the proxy every
     * declaration read answers alike; an assignment still
     * reaches the computed declaration itself and is refused
     * there, as a browser refuses it. */
    install(function () {
      if (typeof o.getComputedStyle !== 'function') return;
      var nativeComputed = o.getComputedStyle;
      installWrapper(o, 'getComputedStyle', function () {
        return styleProxy(
          applyFn(nativeComputed, this, arguments));
      });
    });

    /* ---- Typed OM and registered properties ------------------------------- */
    /* CSSStyleValue.parse is the vendor rewriter's; parseAll, a
     * StylePropertyMap write and a CSSUnparsedValue are not. A
     * CSSUnparsedValue whose members are all strings is judged on
     * the joined text, so an address split across members is
     * rewritten too; one carrying a variable reference is judged
     * as rewriteUnparsedMembers gives, and the variable's own
     * value is rewritten where it is set. Every read back - a
     * map's get, getAll,
     * entries, values, forEach and iteration, a parse result, an
     * unparsed value's members - answers the real address through
     * unrewriteStyleValue, and every write of such a value
     * rewrites it again through rewriteStyleValue, so a value
     * read back and handed in elsewhere loads through the proxy. */
    install(function () {
      listForEach(['set', 'append'], function (key) {
        wrapCssMethod(
          o.StylePropertyMap && o.StylePropertyMap.prototype,
          key, function (args) {
            /* The name converted once, before the values are
             * judged under it: a name that is no string
             * stands judged as no custom property, and the
             * native conversion then makes it one. */
            if (args.length > 0) {
              args[0] = judgedObjectString(args[0]);
            }
            for (var i = 1; i < args.length; i++) {
              args[i] = rewriteStyleValue(args[0], args[i]);
            }
          });
      });
      var readOnly = o.StylePropertyMapReadOnly &&
        o.StylePropertyMapReadOnly.prototype;
      if (readOnly && typeof readOnly.get === 'function') {
        var nativeGet = readOnly.get;
        installWrapper(readOnly, 'get', function (name) {
          var nameText = arguments.length
            ? judgedObjectString(name) : name;
          return unrewriteStyleValue(nameText,
            arguments.length
              ? callFn(nativeGet, this, nameText)
              : applyFn(nativeGet, this, arguments));
        });
      }
      if (readOnly && typeof readOnly.getAll === 'function') {
        var nativeGetAll = readOnly.getAll;
        installWrapper(readOnly, 'getAll', function (name) {
          var nameText = arguments.length
            ? judgedObjectString(name) : name;
          return unrewriteStyleValue(nameText,
            arguments.length
              ? callFn(nativeGetAll, this, nameText)
              : applyFn(nativeGetAll, this, arguments));
        });
      }
      /* Iteration stands on the native entries, the one route
       * that names each property beside its values, so values
       * and forEach read back under their own names too. */
      if (readOnly && typeof readOnly.entries === 'function') {
        var nativeEntries = readOnly.entries;
        var readEntries = function (map) {
          var iterator = callFn(nativeEntries, map);
          var wrapped = {
            next: function () {
              var step = iterator.next();
              if (step.done) return step;
              return {
                done: false,
                value: [step.value[0], unrewriteStyleValue(
                  step.value[0], step.value[1])]
              };
            }
          };
          wrapped[symbolIterator] = function () { return wrapped; };
          if (typeof iterator.return === 'function') {
            wrapped.return = function (value) {
              return iterator.return(value);
            };
          }
          return wrapped;
        };
        installWrapper(readOnly, 'entries', function () {
          return readEntries(this);
        });
        if (typeof readOnly[symbolIterator] === 'function') {
          installWrapper(readOnly, symbolIterator, function () {
            return readEntries(this);
          });
        }
        if (typeof readOnly.values === 'function') {
          installWrapper(readOnly, 'values', function () {
            var entries = readEntries(this);
            var wrapped = {
              next: function () {
                var step = entries.next();
                return step.done ? step
                  : { done: false, value: step.value[1] };
              }
            };
            wrapped[symbolIterator] = function () {
              return wrapped;
            };
            if (typeof entries.return === 'function') {
              wrapped.return = function (value) {
                return entries.return(value);
              };
            }
            return wrapped;
          });
        }
        if (typeof readOnly.forEach === 'function') {
          installWrapper(readOnly, 'forEach',
            function (callback, thisArg) {
              var entries = readEntries(this);
              var step;
              while (!(step = entries.next()).done) {
                callFn(callback, thisArg, step.value[1],
                  step.value[0], this);
              }
            });
        }
      }
      if (NativeCSSStyleValue &&
          typeof o.CSSStyleValue.parse === 'function') {
        var nativeParse = o.CSSStyleValue.parse;
        installWrapper(o.CSSStyleValue, 'parse', function (name) {
          var args = callFn(arraySlice, arguments);
          if (args.length > 0) args[0] = judgedObjectString(name);
          return unrewriteStyleValue(
            args[0], applyFn(nativeParse, this, args));
        });
      }
      if (NativeCSSStyleValue &&
          typeof o.CSSStyleValue.parseAll === 'function') {
        var nativeParseAll = o.CSSStyleValue.parseAll;
        installWrapper(o.CSSStyleValue, 'parseAll',
          function (name) {
            var args = callFn(arraySlice, arguments);
            if (args.length > 0) {
              args[0] = judgedObjectString(name);
            }
            if (args.length > 1) {
              args[1] = rewriteStyleValue(args[0], args[1]);
            }
            return unrewriteStyleValue(
              args[0], applyFn(nativeParseAll, this, args));
          });
      }
      wrapCssConstructor('CSSUnparsedValue', function (args) {
        var members = args[0];
        if (!members || typeof members === 'string') return;
        /* A member that is neither a string nor a variable
         * reference is converted once and judged as the
         * string it answers, as a write of the value judges
         * it; left standing, the native conversion would
         * make it a string naming the real address. */
        var list = listMap(arrayFrom(members), function (member) {
          return typeof member === 'string' ||
              isVarReference(member)
            ? member : judgedObjectString(member);
        });
        var rewritten = rewriteUnparsedMembers(list, null);
        args[0] = rewritten;
      });
      /* An unparsed value's members read back in real form, its
       * length standing with the members iteration yields. */
      var unparsedProto = o.CSSUnparsedValue &&
        o.CSSUnparsedValue.prototype;
      if (unparsedProto &&
          typeof nativeUnparsedIterator === 'function') {
        try {
          objectDefineProperty(unparsedProto, symbolIterator, {
            configurable: true,
            writable: true,
            value: function () {
              return unparsedReadMembers(this)[symbolIterator]();
            }
          });
        } catch (err) { /* members stand as stored */ }
        /* Its serialisation likewise: rebuilt from the read-back
         * members through the native constructor, so the escaped
         * form names the real address as a browser's does. */
        var nativeUnparsedToString = unparsedProto.toString;
        if (typeof nativeUnparsedToString === 'function') {
          try {
            objectDefineProperty(unparsedProto, 'toString', {
              configurable: true,
              writable: true,
              value: function () {
                var members = unparsedReadMembers(this);
                if (nativeCssUnparsedValue) {
                  try {
                    return callFn(nativeUnparsedToString, nativeCssUnparsedValue(members));
                  } catch (err) { /* fall through */ }
                }
                return unrewriteCssText(
                  callFn(nativeUnparsedToString, this));
              }
            });
          } catch (err) { /* serialisation stands as stored */ }
        }
        var lengthDesc = objectGetOwnPropertyDescriptor(
          unparsedProto, 'length');
        if (lengthDesc && typeof lengthDesc.get === 'function' &&
            lengthDesc.configurable) {
          var nativeLength = lengthDesc.get;
          try {
            objectDefineProperty(unparsedProto, 'length', {
              configurable: true,
              enumerable: lengthDesc.enumerable,
              get: function () {
                return stateHas(unparsedCollecting, this)
                  ? callFn(nativeLength, this)
                  : unparsedReadMembers(this).length;
              }
            });
          } catch (err) { /* length stands as stored */ }
        }
      }
      /* An @property rule's initial-value is rewritten with the
       * rule text; the same registration through
       * CSS.registerProperty was not. The caller's descriptor is
       * copied, not mutated. */
      wrapCssMethod(o.CSS, 'registerProperty', function (args) {
        var descriptor = args[0];
        if (!descriptor || (typeof descriptor !== 'object' &&
            typeof descriptor !== 'function')) return;
        /* Each member is read once, into the copy the native
         * call reads, and an initialValue that is a string
         * or converts to one is judged as that string: read
         * again for the judging, a getter could answer the
         * copy one value and the judging another, and a
         * value that is no string until the native
         * conversion makes it one would stand unjudged. A
         * primitive initialValue stands in the copy as
         * read, for the native conversion. */
        var initialValue = descriptor.initialValue;
        if (typeof initialValue !== 'string' &&
            !(initialValue &&
              (typeof initialValue === 'object' ||
                typeof initialValue === 'function'))) {
          return;
        }
        var copy = {};
        listForEach(objectKeys(descriptor), function (key) {
          copy[key] = key === 'initialValue'
            ? initialValue : descriptor[key];
        });
        listForEach(['name', 'syntax', 'inherits'],
          function (key) {
            if (!(key in copy) && key in descriptor) {
              copy[key] = descriptor[key];
            }
          });
        copy.initialValue = rewriteCustomPropValue(
          rewriteCssText(judgedObjectString(initialValue)));
        args[0] = copy;
      });
    });

    /* ---- tab visibility -------------------------------------------------- */
    /*
     * A background tab's frame is hidden with visibility and
     * content-visibility (container.css), which stops its
     * rendering lifecycle as a background browser tab's does,
     * but the document itself still reads visible: document.hidden
     * is false, visibilityState is 'visible' and no
     * visibilitychange fires when the shell switches tabs. The
     * plugin watches the tab frame's is-active class and reports
     * it here (boot.registerTabVisibility, answering the state
     * the document starts in); the document then reads hidden
     * while its tab is in the background, visibilitychange fires
     * on each switch, and hasFocus answers false there, as in a
     * background browser tab. The shell window itself being
     * hidden stands as the browser reports it, through the
     * native getters and its own visibilitychange. A dialog in
     * a background tab is suppressed by the dialog section
     * below, which captures the hidden getter this section
     * installs - the tabVisible closure itself - so a
     * document.hidden the page defines cannot answer for it.
     */
    install(function () {
      if (!registerTabVisibility) return;
      var proto = o.Document && o.Document.prototype;
      if (!proto) return;
      var hiddenDesc = objectGetOwnPropertyDescriptor(proto, 'hidden');
      var stateDesc = objectGetOwnPropertyDescriptor(
        proto, 'visibilityState');
      if (!hiddenDesc || typeof hiddenDesc.get !== 'function' ||
          !stateDesc || typeof stateDesc.get !== 'function') return;
      var nativeHidden = hiddenDesc.get;
      /* The window survives navigations and this section is
       * installed per document, so a listener left from a
       * document the tab has left must not announce on the
       * document that replaced it. */
      var installDoc = patchDocument;
      var tabVisible = true;
      var lastHidden = null;
      var dispatching = false;
      var dispatchPending = 0;
      /* The tab's standing as it is now, read from the
       * shell's mark itself where the boot object answers
       * it: the observer that announces a switch runs as a
       * microtask, so the closure alone still answers the
       * old standing inside the task that switched - a
       * dialog whose message conversion opened a tab in
       * front of this one would show over it. The closure
       * stands where no such answer stands. */
      function tabInFront() {
        if (tabVisibleNow) {
          try { return tabVisibleNow() !== false; }
          catch (err) { /* the closure stands */ }
        }
        return tabVisible;
      }
      function isHidden() {
        if (!tabInFront()) return true;
        try { return !!callFn(nativeHidden, patchDocument); }
        catch (err) { return false; }
      }
      function note(nativeEvent) {
        var hidden = isHidden();
        if (lastHidden === hidden) return;
        var first = lastHidden === null;
        lastHidden = hidden;
        if (first || nativeEvent) return;
        /* A switch made by a listener of the event itself
         * stands as a further change to announce, not one
         * swallowed by the dispatch it arrived in: it is
         * counted here and dispatched once the standing
         * dispatch returns, as many times as the tab
         * switched inside it. */
        if (dispatching) {
          dispatchPending++;
          return;
        }
        dispatching = true;
        try {
          do {
            dispatchPending = 0;
            try {
              callFn(nativeDispatchEvent, patchDocument,
                new NativeEvent('visibilitychange'));
            } catch (err) { /* ignore */ }
          } while (dispatchPending > 0);
        } finally {
          dispatching = false;
        }
      }
      try {
        tabVisible = registerTabVisibility(function (visible) {
          /* Only a change of the tab's own standing is this
           * section's to announce: the shell window going
           * hidden or visible is the browser's event, already
           * delivered, and a class change that leaves the tab
           * where it was announces nothing. */
          if (o.document !== installDoc) return;
          if ((visible !== false) === tabVisible) return;
          tabVisible = visible !== false;
          note(false);
        }) !== false;
      } catch (err) {
        return; /* the document reads as the browser reports it */
      }
      objectDefineProperty(proto, 'hidden', {
        get: facadeFunction(function () {
          if (this !== o.document) {
            return callFn(nativeHidden, this);
          }
          return isHidden();
        }, 'get'),
        enumerable: true,
        configurable: true
      });
      objectDefineProperty(proto, 'visibilityState', {
        get: facadeFunction(function () {
          if (this !== o.document) {
            return callFn(stateDesc.get, this);
          }
          return isHidden() ? 'hidden' : 'visible';
        }, 'get'),
        enumerable: true,
        configurable: true
      });
      if (typeof proto.hasFocus === 'function') {
        var nativeHasFocus = proto.hasFocus;
        installWrapper(proto, 'hasFocus', function () {
          if (this === o.document && !tabInFront()) return false;
          return applyFn(nativeHasFocus, this, arguments);
        }, function () { return false; });
      }
      /* The shell window going hidden is the browser's own
       * visibilitychange, already delivered to the page; it is
       * noted here so the next tab switch is judged against the
       * state the page last saw, not dispatched a second time. */
      callFn(nativeAddEventListener, patchDocument, 'visibilitychange', function (ev) {
        if (ev.isTrusted) note(true);
      }, true);
      note(false);
    });

    /* ---- dialogs --------------------------------------------------------- */
    /*
     * alert / confirm / prompt: the browser's dialog names the
     * proxy origin, so the message itself is headed with the real
     * site's host, in the form a browser heading takes. While the
     * document is hidden - a background tab, a frame in one - the
     * dialog is suppressed instead of blocking the shell from
     * behind it: alert returns, confirm answers false and prompt
     * answers null, and the shell is told, so it can name the site
     * whose dialog was suppressed. print stands under the same
     * suppression: a background tab's print would raise the
     * browser's print dialog over the tab in front. Suppression
     * is rate-limited: a page looping on a suppressed dialog
     * would otherwise spin without ever yielding, so past a burst
     * of them the call throws, which ends the loop. A dialog in a
     * visible document is the native one, heading aside.
     */
    install(function () {
      var suppressedAt = [];
      /* The hidden getter as it stands at install: the tab
       * visibility section's, closing over the tab's standing,
       * or the native one where that section did not install.
       * Called directly, it answers for the document whatever
       * descriptor the page later defines on the document or
       * the prototype, which a live document.hidden read would
       * take as the answer. */
      var docProto = o.Document && o.Document.prototype;
      var hiddenDesc = docProto &&
        objectGetOwnPropertyDescriptor(docProto, 'hidden');
      var capturedHidden = hiddenDesc &&
        typeof hiddenDesc.get === 'function' ? hiddenDesc.get : null;
      function documentHidden() {
        if (!capturedHidden) return false;
        try { return !!callFn(capturedHidden, patchDocument); }
        catch (err) { return false; }
      }
      function dialogSuppressed(type) {
        /* A sandboxed frame without allow-modals shows no dialog,
         * visible or not, and the shell is not told: the embedding
         * site chose the restriction. */
        if (!sandboxAllows('allow-modals')) return true;
        if (!documentHidden()) return false;
        var now = dateNow();
        suppressedAt = listFilter(suppressedAt, function (at) {
          return now - at < 10000;
        });
        pushItem(suppressedAt, now);
        notifyShell('dialog-suppressed', { detail: type });
        if (suppressedAt.length > 20) {
          throw new NativeError(
            'Dialogs from a hidden document are suppressed.');
        }
        return true;
      }
      function headed(message) {
        var text = message === undefined ? '' : NativeString(message);
        var cur = null;
        try { cur = currentRealUrl(); } catch (err) { /* ignore */ }
        if (!cur || isOpaque()) return text;
        return cur.host + ' says:\n\n' + text;
      }
      /* The message is converted between two suppression
       * judgements: a conversion that backgrounds the tab -
       * a link it clicks, a tab it opens - leaves the
       * document hidden by the time the dialog would show,
       * and the second judgement suppresses it there. A
       * document already hidden answers at the first, its
       * message never converted, as before; a visible one
       * is counted at neither. */
      if (typeof o.alert === 'function') {
        var nativeAlert = o.alert;
        installWrapper(o, 'alert', function (message) {
          if (dialogSuppressed('alert')) return undefined;
          var text = headed(arguments.length ? message : undefined);
          if (dialogSuppressed('alert')) return undefined;
          return callFn(nativeAlert, o, text);
        }, function () { return undefined; });
      }
      if (typeof o.confirm === 'function') {
        var nativeConfirm = o.confirm;
        installWrapper(o, 'confirm', function (message) {
          if (dialogSuppressed('confirm')) return false;
          var text = headed(arguments.length ? message : undefined);
          if (dialogSuppressed('confirm')) return false;
          return callFn(nativeConfirm, o, text);
        }, function () { return false; });
      }
      if (typeof o.print === 'function') {
        var nativePrint = o.print;
        installWrapper(o, 'print', function () {
          if (dialogSuppressed('print')) return undefined;
          return callFn(nativePrint, o);
        }, function () { return undefined; });
      }
      /* A printed page's link destinations are read from the
       * document as it stands, proxied hrefs and all, so a saved
       * PDF's links would name proxied addresses that work
       * nowhere outside this shell. For the print itself, link
       * hrefs are put back to the real addresses and restored
       * after; a href loads nothing, so the swap fetches nothing,
       * and subresource addresses are left proxied, as changing
       * those would make this browser fetch them directly. The
       * browser's own print header and footer still name the
       * proxied document address, which no page script can
       * change. Links in open shadow trees and in closed trees
       * the page created through attachShadow (recorded above)
       * are swapped too; a link in a declarative closed tree
       * cannot be reached, so its printed destination still
       * names the proxied address. */
      var printHeld = null;
      function printLinks() {
        var links = [];
        var seenRoots = [];
        function walk(root) {
          if (!root || indexOfOf(seenRoots, root) !== -1) return;
          pushItem(seenRoots, root);
          var found = queryAll(root, 'a[*|href], area[href]');
          for (var i = 0; i < found.length; i++) pushItem(links, found[i]);
          var all = queryAll(root, '*');
          for (var j = 0; j < all.length; j++) {
            var shadow = getShadowRoot(all[j]);
            if (!shadow) {
              try {
                shadow = stateGet(closedShadowRoots, all[j]);
              } catch (err) { /* none */ }
            }
            if (shadow) walk(shadow);
          }
        }
        walk(patchDocument);
        return links;
      }
      /* Only the browser's own print swaps the hrefs: a synthetic
       * beforeprint a page dispatches itself would leave every
       * link standing with its real href in the document the
       * browser holds, a navigation destination outside the
       * proxy until a matching afterprint the page may never
       * send. The same for the restore: a synthetic afterprint
       * must not end a real print's swap early. */
      callFn(nativeAddEventListener, o, 'beforeprint', function (ev) {
        if (!ev.isTrusted || printHeld) return;
        printHeld = [];
        try {
          var links = printLinks();
          for (var i = 0; i < links.length; i++) {
            try {
              var raw = nativeGetAttr
                ? nativeGetAttr(links[i], 'href') : null;
              var heldRaw = raw;
              if (typeof raw !== 'string' ||
                  indexOfOf(raw, '/sj/') === -1) {
                /* An SVG / MathML link naming its destination
                 * only in xlink:href: the real address stands
                 * in href for the print, which the print reads
                 * ahead of xlink:href, and href is taken off
                 * again after. Writing xlink:href itself would
                 * pass the vendor rewriter and land proxied. */
                if (raw !== null) continue;
                raw = nativeGetAttr
                  ? nativeGetAttr(links[i], 'xlink:href') : null;
                if (typeof raw !== 'string' ||
                    indexOfOf(raw, '/sj/') === -1) {
                  continue;
                }
                heldRaw = null;
              }
              var real = realUrlInText(raw, true);
              if (real === raw || !nativeSetAttr) continue;
              nativeSetAttr(links[i], 'href', real);
              pushItem(printHeld,
                { el: links[i], raw: heldRaw, set: real });
            } catch (err) { /* this link stands as it is */ }
          }
        } catch (err) { /* the printed links stand as they are */ }
      });
      callFn(nativeAddEventListener, o, 'afterprint', function (ev) {
        if (!ev.isTrusted || !printHeld) return;
        var held = printHeld;
        printHeld = null;
        listForEach(held, function (entry) {
          try {
            /* Only a href still standing as the swap left it
             * is restored: one the page rewrote while the
             * print stood is the page's, and putting the
             * held value back would overwrite it. */
            var current = nativeGetAttr
              ? nativeGetAttr(entry.el, 'href') : null;
            if (current !== entry.set) return;
            if (entry.raw === null) {
              if (nativeRemoveAttr) {
                nativeRemoveAttr(entry.el, 'href');
              }
            } else if (nativeSetAttr) {
              nativeSetAttr(entry.el, 'href', entry.raw);
            }
          } catch (err) { /* the element is gone */ }
        });
      });
      if (typeof o.prompt === 'function') {
        var nativePrompt = o.prompt;
        installWrapper(o, 'prompt', function (message, value) {
          if (dialogSuppressed('prompt')) return null;
          var text = headed(arguments.length ? message : undefined);
          var defaultText = arguments.length < 2
            ? undefined : judgedString(value);
          if (dialogSuppressed('prompt')) return null;
          return callFn(nativePrompt, o, text, defaultText);
        }, function () { return null; });
      }
    });

    /* ---- fragment in the proxied URL ------------------------------------- */
    /*
     * The fragment of a proxied URL stands in plain text in it: the
     * codec keeps a fragment in its serialised form, so whatever a
     * site puts after the '#' - an anchor, a route, a token - is
     * readable in the address bar, in history and in a copied URL.
     * The shell is told when the tab's top document carries one,
     * and when it changes, so it can warn about that; the fragment
     * itself never crosses the bridge.
     */
    install(function () {
      if (!isTabTop()) return;
      var noteFragment = function () {
        try {
          var hash = new NativeURL(getLocation(o).href).hash;
          if (hash && hash !== '#') notifyShell('plaintext-fragment');
        } catch (err) { /* ignore */ }
      };
      callFn(nativeAddEventListener, o, 'hashchange', noteFragment);
      noteFragment();
    });

    /* ---- shell shortcuts ------------------------------------------------- */
    /*
     * The shell's shortcuts, pressed with focus inside the page: the
     * Alt-based chords of ui/shortcuts.js (new / close / reopen tab,
     * address bar, tab by position and next / previous, history,
     * reload, home, bookmarks), the Ctrl page zoom and Alt
     * interface zoom chords (Plus or =, Minus, 0; a held key
     * repeats, as in a browser), the find
     * chords (Ctrl+F, Ctrl+G / Ctrl+Shift+G and F3 / Shift+F3;
     * stepping repeats, opening does not), F5 for reload, and the
     * mouse back / forward buttons. Only trusted
     * events are forwarded, so a page cannot drive the shell by
     * dispatching its own. A key the page claims with an accesskey
     * is left to the page: Alt+key is the accesskey chord, and the
     * page's own shortcut wins over the shell's.
     *
     * Forwarding goes through the bridge's shortcut method:
     *   shortcut({ opener, action, index }) -> boolean handled
     * with action one of the names ui/shortcuts.js uses and index the
     * digit for activateAt, null otherwise. Without it, the actions
     * the rest of the bridge already covers are performed through it
     * (a new tab, closing this tab where the bridge allows it,
     * history traversal), and the rest are left to the page.
     */
    install(function () {
      if (!shell) return;
      function hasAccesskey(key) {
        try {
          var els = queryAll(patchDocument, '[accesskey]');
          for (var i = 0; i < els.length; i++) {
            var tokens = stringSplit(stringToLowerCase(NativeString(callFn(getAttr, els[i], 'accesskey') || '')), /\s+/);
            if (indexOfOf(tokens, key) !== -1) return true;
          }
        } catch (err) { /* no readable accesskeys */ }
        return false;
      }
      function forward(action, index) {
        if (typeof shell.shortcut === 'function') {
          try {
            return callShell('shortcut', [{
              opener: o, action: action, index: index == null ? null : index
            }]) === true;
          } catch (err) {
            return false;
          }
        }
        try {
          switch (action) {
            case 'newTab': {
              var opened = callShell('openTab', [{
                url: 'about:blank', active: true, name: null, opener: o,
                noopener: false, noreferrer: false, userActivated: true,
                source: 'link'
              }]);
              return !!opened && !opened.blocked;
            }
            case 'closeActive':
              return callShell('closeTabOf', [tabTop]) === true;
            case 'back':
              return callShell('traverse', [tabTop, -1]) === true;
            case 'forward':
              return callShell('traverse', [tabTop, 1]) === true;
            default:
              return false;
          }
        } catch (err) {
          return false;
        }
      }
      callFn(nativeAddEventListener, o, 'keydown', function (ev) {
        if (!ev.isTrusted || ev.isComposing || ev.keyCode === 229) return;
        var action = null;
        var index = null;
        var key = null;
        /* A held key whose action does not repeat - opening
         * find, print, F5, an Alt chord - is claimed on its
         * repeat the same way, so the host browser's own find,
         * print, reload or history traversal does not take the
         * shell instead. The repeat still reaches the page's
         * own handlers, as it did standing unclaimed. */
        var claimOnly = false;
        if (ev.ctrlKey && !ev.altKey && !ev.metaKey &&
            (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd' ||
             ev.key === '-' || ev.key === '_' ||
             ev.code === 'NumpadSubtract' ||
             ev.key === '0' || ev.code === 'Numpad0')) {
          /* Zoom, as ui/shortcuts.js reads it; Alt or Meta beside
           * Ctrl is not a zoom chord, and a held key repeats. */
          action = ev.key === '+' || ev.key === '=' ||
              ev.code === 'NumpadAdd' ? 'zoomIn'
            : ev.key === '0' || ev.code === 'Numpad0' ? 'zoomReset'
            : 'zoomOut';
        } else if (ev.altKey && !ev.ctrlKey && !ev.metaKey &&
            (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd' ||
             ev.key === '-' || ev.key === '_' ||
             ev.code === 'NumpadSubtract' ||
             ev.key === '0' || ev.code === 'Numpad0')) {
          /* Interface zoom, the Alt form of the page zoom chord,
           * as common/shortcut-keys.js reads it; a held key
           * repeats, and an accesskey claiming the key keeps it
           * for the page, as with the other Alt chords. */
          action = ev.key === '+' || ev.key === '=' ||
              ev.code === 'NumpadAdd' ? 'interfaceZoomIn'
            : ev.key === '0' || ev.code === 'Numpad0'
              ? 'interfaceZoomReset'
            : 'interfaceZoomOut';
          key = typeof ev.key === 'string' ? stringToLowerCase(ev.key) : null;
        } else if (ev.code === 'F3' && !ev.ctrlKey && !ev.altKey &&
            !ev.metaKey) {
          action = ev.shiftKey ? 'findPrev' : 'findNext';
        } else if (ev.ctrlKey && !ev.altKey && !ev.metaKey &&
            typeof ev.key === 'string' &&
            (stringToLowerCase(ev.key) === 'f' && !ev.shiftKey ||
             stringToLowerCase(ev.key) === 'g')) {
          if (stringToLowerCase(ev.key) === 'f') {
            action = 'find';
            claimOnly = ev.repeat;
          } else {
            action = ev.shiftKey ? 'findPrev' : 'findNext';
          }
        } else if (ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey &&
            ev.code === 'KeyP') {
          action = 'print';
          claimOnly = ev.repeat;
        } else if (ev.code === 'F5' && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
          action = 'reload';
          claimOnly = ev.repeat;
        } else {
          if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
          if (ev.shiftKey && ev.code !== 'KeyT' && ev.code !== 'KeyB') return;
          if (ev.code === 'KeyT') {
            action = ev.shiftKey ? 'reopenClosed' : 'newTab'; key = 't';
          } else if (ev.code === 'KeyW') { action = 'closeActive'; key = 'w'; }
          else if (ev.code === 'KeyL') { action = 'focusAddress'; key = 'l'; }
          else if (ev.code === 'KeyD') { action = 'focusAddress'; key = 'd'; }
          else if (ev.code === 'KeyR') { action = 'reload'; key = 'r'; }
          else if (ev.code === 'KeyB') { action = ev.shiftKey ? 'bookmarkPage' : 'openBookmarks'; key = 'b'; }
          else if (ev.code === 'KeyH') { action = 'openHistory'; key = 'h'; }
          else if (ev.code === 'KeyJ') { action = 'openDownloads'; key = 'j'; }
          else if (ev.code === 'KeyZ') { action = 'toastAction'; key = 'z'; }
          else if (ev.code === 'ArrowLeft') action = 'back';
          else if (ev.code === 'ArrowRight') action = 'forward';
          else if (ev.code === 'Home') action = 'home';
          else if (ev.code === 'PageDown') action = 'nextTab';
          else if (ev.code === 'PageUp') action = 'prevTab';
          else if (regexpTest(/^Digit[1-9]$/, ev.code || '')) {
            action = 'activateAt';
            index = NativeNumber(sliceOf(ev.code, 5));
            key = NativeString(index);
          }
          claimOnly = ev.repeat;
        }
        if (!action || (key && hasAccesskey(key))) return;
        if (claimOnly) {
          ev.preventDefault();
          return;
        }
        if (forward(action, index)) {
          ev.preventDefault();
          ev.stopPropagation();
        } else {
          /* The shell did not take the chord (its interface is
           * being replaced, say): the chord is still the
           * shell's, claimed so the host browser's own handling
           * does not take the shell, and the page's handlers
           * still see it. */
          ev.preventDefault();
        }
      }, true);
      /* Escape is the page's first: this listener runs in the
       * bubble phase, after the page's own handlers, and a page
       * that claimed the key (preventDefault, or stopping its
       * propagation before it reaches the window) keeps it.
       * Unclaimed, it closes the shell's layers - the drawer,
       * the find bar, a panel, or stops loading - as Escape
       * with focus in the interface does, so the find bar
       * closes from the page as it does in a browser. */
      callFn(nativeAddEventListener, o, 'keydown', function (ev) {
        if (!ev.isTrusted || ev.isComposing || ev.keyCode === 229 ||
            ev.repeat || ev.defaultPrevented) return;
        if (ev.key !== 'Escape' || ev.altKey || ev.ctrlKey ||
            ev.metaKey || ev.shiftKey) return;
        if (forward('escape', null)) ev.preventDefault();
      });
      /* The mouse back / forward buttons: their default action would
       * traverse this frame's own history, so it is always stopped,
       * and the traversal is the shell's. Acting on auxclick matches
       * the interface's own handling of the same buttons. */
      callFn(nativeAddEventListener, o, 'mousedown', function (ev) {
        if (ev.isTrusted && (ev.button === 3 || ev.button === 4)) {
          ev.preventDefault();
        }
      }, true);
      callFn(nativeAddEventListener, o, 'mouseup', function (ev) {
        if (ev.isTrusted && (ev.button === 3 || ev.button === 4)) {
          ev.preventDefault();
        }
      }, true);
      callFn(nativeAddEventListener, o, 'auxclick', function (ev) {
        if (!ev.isTrusted || (ev.button !== 3 && ev.button !== 4)) return;
        ev.preventDefault();
        if (forward(ev.button === 3 ? 'back' : 'forward', null)) {
          ev.stopPropagation();
        }
      }, true);
    });

    /* ---- window.name ----------------------------------------------------- */
    /*
     * A frame's browsing-context name is not always the page's:
     * the tab frame's is the shell's own element name, and an
     * unnamed nested frame's is a random name the controller
     * mints onto the element and the browsing context so target
     * rewriting can name the frame. The native window.name would
     * leak either to the page, and at the top the shell's name
     * poller would read a mint that landed there as the page
     * renaming itself, claiming the random name for the tab.
     * window.name is therefore held here: at the top it is the
     * tab's claimed name - '' when it claims none - reported to
     * the shell on every set so the claim moves at once; in a
     * nested frame it starts as the name the page gave the frame
     * (boot.initialWindowName, '' for a minted name) and a set
     * stays in the frame. Either way the value is written
     * through to the native name so a form target naming it
     * still finds this frame, except that an empty nested name
     * writes the minted name back (boot.mintedFrameName), so
     * the frame stays findable by the internal name target
     * rewriting uses while the page reads ''. A temporary POST
     * name at the top is the one set that is not a rename: the
     * patch notes it with the shell first (noteTempWindowName),
     * and that note arms the shell to adopt the next set
     * without renaming.
     */
    install(function () {
      if (!shell) return;
      var top = isTabTop();
      if (top && typeof shell.windowName !== 'function') return;
      var desc = objectGetOwnPropertyDescriptor(o, 'name');
      if (!desc || typeof desc.get !== 'function' ||
          typeof desc.set !== 'function') return;
      var claimed = '';
      if (top) {
        try {
          var initial = callShell('windowName', [o]);
          if (typeof initial === 'string') claimed = sliceOf(initial, 0, 200);
        } catch (err) { /* no claimed name */ }
      } else if (typeof boot.initialWindowName === 'string') {
        claimed = sliceOf(boot.initialWindowName, 0, 200);
      }
      var minted = !top && typeof boot.mintedFrameName === 'string' &&
        boot.mintedFrameName ? boot.mintedFrameName : null;
      var current = claimed;
      function nativeName() {
        return current === '' && minted ? minted : current;
      }
      objectDefineProperty(o, 'name', {
        get: facadeFunction(function () { return current; }, 'get'),
        set: facadeFunction(function (value) {
          current = sliceOf(NativeString(value), 0, 200);
          try { callFn(desc.set, o, nativeName()); } catch (err) { /* ignore */ }
          if (top && typeof shell.renameWindow === 'function') {
            try { callShell('renameWindow', [o, current]); }
            catch (err) { /* the poller still sees the change */ }
          }
          if (!top) {
            /* The rename moves the named property in the
             * embedder document, with no mutation there for
             * its observer to see: report it so the embedder's
             * patch syncs its named accessors before this
             * script continues. */
            try {
              var parent = getParent(o);
              if (parent && parent !== o) {
                callFn(nativeDispatchEvent, parent,
                  new NativeCustomEvent('yoroxy-frame-name'));
              }
            } catch (err) { /* the embedder syncs on its observer */ }
          }
        }, 'set'),
        enumerable: true,
        configurable: true
      });
      /* The native name follows the page-visible one from the
       * start, replacing the frame's internal name at the top
       * and standing as the minted name in an unnamed nested
       * frame. */
      try { callFn(desc.set, o, nativeName()); } catch (err) { /* ignore */ }
    });

    /* ---- window.opener --------------------------------------------------- */
    /*
     * When the bridge supplies an opener handle for this tab
     * (openerHandle(win) -> handle | null), window.opener is
     * the handle facade over it (wrapHandle), in the whole
     * shape a window.open result stands in:
     * postMessage and closed, the name readable and writable,
     * the location setter navigating the opener, focus and
     * close as a script-closable tab allows, and document,
     * storage and history throwing, location reads throwing
     * cross-origin. A thinner opener-only shape broke that
     * surface and, worse, a named window.open reusing the
     * opener tab answered the thin facade as its result. The
     * price of the full shape is the browser's own: the popup
     * can read and set the opener's name and navigate the
     * opener, as it can in a browser. Delivery - including
     * the targetOrigin check against the opener document
     * actually present - is the bridge's, as it is for a
     * window.open handle, and a message from the opener
     * names this facade as its source. Without a handle,
     * window.opener stays null.
     */
    install(function () {
      if (!shell || !isTabTop() || typeof shell.openerHandle !== 'function') return;
      var handle;
      try {
        handle = callShell('openerHandle', [o]);
      } catch (err) {
        return;
      }
      if (!handle || typeof handle.postMessage !== 'function') return;
      var facade = wrapHandle(handle, true);
      /* The native opener is replaceable: a page assigning
       * window.opener (an OAuth page clearing it, say) reads its own
       * value back. The Scramjet property name answers the same. */
      var replaced = false;
      var replacement = null;
      var openerGetter = facadeFunction(function () {
        return replaced ? replacement : facade;
      }, 'get');
      var openerSetter = facadeFunction(function (value) {
        replaced = true;
        replacement = value;
      }, 'set');
      listForEach(['opener', '$scramjet__opener'], function (key) {
        try {
          objectDefineProperty(o, key, {
            get: openerGetter,
            set: openerSetter,
            enumerable: true,
            configurable: true
          });
        } catch (err) { /* this name stays as it was */ }
      });
    });

    /* ---- detached link click() ------------------------------------------ */
    /* A click() on a link that is not connected to the document
     * dispatches on the element alone: the window listeners above
     * never see it, and the native activation would open a real
     * browser page for a _blank target (or navigate this frame to
     * the address as it stands). The element's click is hooked so a
     * detached link goes through the same plan a connected click
     * does. The click event is dispatched first, so the page's own
     * handlers on the element run and can cancel or retarget it, and
     * the plan is read from the element as they left it. The
     * dispatch itself is kept from running the link's activation
     * (below), so one click is one download or navigation. A
     * javascript: link naming this frame keeps its native click,
     * script and all; a connected link is untouched. */
    install(function detachedLinkClick() {
      var nativeClick = o.HTMLElement && o.HTMLElement.prototype.click;
      var nativeSvgClick = NativeSVGElement && o.SVGElement.prototype.click;
      if (typeof nativeClick !== 'function') return;
      function nativeClickFor(el) {
        return NativeSVGElement && isInstanceOf(el, NativeSVGElement) &&
          typeof nativeSvgClick === 'function' ? nativeSvgClick : nativeClick;
      }
      function click() {
        var el = this;
        if (!el || isConnectedOf(el) || linkHref(el) === null) {
          return applyFn(nativeClickFor(el), el, arguments);
        }
        if (schemeOf(linkHref(el) || '') === 'javascript:' &&
            parseTarget(elementTarget(el, 'target')).kind === 'self') {
          return applyFn(nativeClickFor(el), el, arguments);
        }
        var event;
        /* A dispatched click on a link runs its activation in
         * the browser even detached and untrusted: left standing,
         * a download link both starts the browser's own download
         * of the proxied address (cancelled on its 404) and is
         * planned below. The href and target are neutralized for
         * the dispatch, as a connected click's are, and restored
         * before the plan is read from the element as the page's
         * handlers left it; a handler that set its own href in
         * the meantime keeps it (neutralize's own rule). */
        var restoreTarget = neutralize(el, 'target');
        var restoreHref = neutralize(el, 'href', NEUTRAL_HREF);
        try {
          event = new NativeMouseEvent('click', {
            bubbles: true, cancelable: true, view: o
          });
          callFn(nativeDispatchEvent, el, event);
        } catch (err) {
          restoreHref();
          restoreTarget();
          return undefined;
        }
        restoreHref();
        restoreTarget();
        if (event.defaultPrevented) return undefined;
        try { takePing(el); } catch (err) { /* ignore */ }
        var ev = {
          type: 'click', button: 0, ctrlKey: false, metaKey: false,
          shiftKey: false, altKey: false, isTrusted: false,
          defaultPrevented: false,
          preventDefault: function () { this.defaultPrevented = true; }
        };
        var fresh;
        try {
          fresh = planLink(ev, false, [el]);
        } catch (err) {
          /* Planning failed: no navigation stands in for it. */
          return undefined;
        }
        if (!fresh) {
          /* A plain self link: navigate this frame to the proxied
           * form ourselves, since the native activation would use
           * the address as it stands on the element. */
          var url = toAbsolute(linkHref(el) || '');
          if (url) {
            sendPings(el);
            navigateWindow(o, url);
          }
          return undefined;
        }
        executeLinkPlan(fresh, ev);
        return undefined;
      }
      listForEach([o.HTMLAnchorElement, o.HTMLAreaElement, o.SVGAElement], function (ctor) {
          if (!ctor || !ctor.prototype) return;
          try {
            objectDefineProperty(ctor.prototype, 'click', {
              value: click, writable: true, configurable: true
            });
          } catch (err) { /* this element keeps its native click */ }
        });
    });

    /* ---- listeners ------------------------------------------------------ */
    callFn(nativeAddEventListener, o, 'click', onLinkCapture, true);
    callFn(nativeAddEventListener, o, 'auxclick', onLinkCapture, true);
    callFn(nativeAddEventListener, o, 'click', onLinkBubble, false);
    callFn(nativeAddEventListener, o, 'auxclick', onLinkBubble, false);
    callFn(nativeAddEventListener, o, 'submit', onSubmitCapture, true);
    callFn(nativeAddEventListener, o, 'submit', onSubmitBubble, false);
  }

  var PATCH_SOURCE = '(' + yoroxyPagePatch.toString() + ')(window.__yoroxyPatchBoot);';

  /* The patch source is rewritten like a page script before it is
   * evaluated in a document: the client's indirectEval does that
   * rewrite on every install, and rewriting this source costs
   * tens of milliseconds, which a page touching many child frames
   * pays once per frame on first access. The rewrite is a
   * function of the client's prefix and its sandbox-opaque /
   * third-party marks (the controller's config is fixed for
   * this document's life); the document's base address is not
   * an input, as the source names no address for the rewrite
   * to resolve against it, so the last
   * rewritten form is kept and reused for a document whose
   * rewrite inputs match, evaluated through the client's native
   * eval instead. One entry only: the source is hundreds of
   * kilobytes, and a document whose inputs differ simply
   * rewrites again. The sourcemap the rewrite registers is
   * captured with the source and registered in each document's
   * client box that does not hold it yet, so function toString
   * in the page unrewrites patch functions as it does after a
   * fresh rewrite. Any failure before the evaluation falls back
   * to the client's indirectEval, the route this replaces. */
  var rewrittenPatch = null;
  function prepareRewrittenPatch(client) {
    var rewriteJs = global.$scramjet && global.$scramjet.rewriteJs;
    if (typeof rewriteJs !== 'function' || !client ||
        !client.context || !client.meta || !client.natives ||
        typeof client.natives.call !== 'function') return null;
    var prefix = client.context.prefix &&
      client.context.prefix.pathname;
    if (!prefix) return null;
    var key = prefix + '\n' +
      (client.__yoroxySandboxOpaque ? '1' : '0') + '\n' +
      (client.__yoroxyCrossSiteEmbedded ? '1' : '0');
    if (rewrittenPatch && rewrittenPatch.key === key) {
      return rewrittenPatch;
    }
    var map = null;
    var tag = null;
    var hadPush = Object.prototype.hasOwnProperty.call(
      global, '$scramjet$pushsourcemap');
    var savedPush = global.$scramjet$pushsourcemap;
    global.$scramjet$pushsourcemap = function (m, t) {
      map = m;
      tag = t;
    };
    var source;
    try {
      source = rewriteJs(PATCH_SOURCE, '(indirect eval proxy)',
        client.context, client.meta);
    } finally {
      if (hadPush) global.$scramjet$pushsourcemap = savedPush;
      else delete global.$scramjet$pushsourcemap;
    }
    if (typeof source !== 'string' || !source) return null;
    rewrittenPatch = { key: key, source: source, map: map, tag: tag };
    return rewrittenPatch;
  }
  function evalPatch(context, win) {
    var prepared = null;
    try {
      prepared = prepareRewrittenPatch(context.client);
    } catch (err) { /* the indirectEval below stands */ }
    if (!prepared) {
      context.client.indirectEval(PATCH_SOURCE);
      return;
    }
    var client = context.client;
    if (prepared.map && prepared.tag && client.box &&
        client.box.sourcemaps &&
        !client.box.sourcemaps[prepared.tag]) {
      try {
        win.$scramjet$pushsourcemap(prepared.map, prepared.tag);
      } catch (err) { /* toString answers the rewritten form */ }
    }
    client.natives.call('eval', null, prepared.source);
  }

  function createScramjetPatchPlugin(getShell) {
    var ManagedPlugin = global.$scramjetController.ManagedPlugin;
    /* The shell's own frame walks read the real windows: the
     * vendor traps answer a page the judged window (facade or
     * null), so the plugin reads through the native getters of
     * this realm, which answer for any frame in the tab. */
    function nativeGetter(obj, prop) {
      var desc = obj && Object.getOwnPropertyDescriptor(obj, prop);
      return desc && desc.get ? desc.get : null;
    }
    var nativeFrameElementGetter = nativeGetter(global, 'frameElement');
    var nativeParentGetter = nativeGetter(global, 'parent');
    var nativeContentWindowGetter = nativeGetter(
      global.HTMLIFrameElement && global.HTMLIFrameElement.prototype,
      'contentWindow');
    var nativeFramesGetter = nativeGetter(global, 'frames');
    var nativeReferrerGetter = nativeGetter(
      global.Document && global.Document.prototype, 'referrer');
    function frameElementOf(win) {
      try { return nativeFrameElementGetter ? nativeFrameElementGetter.call(win) : win.frameElement; }
      catch (err) { return null; }
    }
    function parentOf(win) {
      try { return nativeParentGetter ? nativeParentGetter.call(win) : win.parent; }
      catch (err) { return win; }
    }
    function contentWindowOf(el) {
      try { return nativeContentWindowGetter ? nativeContentWindowGetter.call(el) : el.contentWindow; }
      catch (err) { return null; }
    }
    /* A frame element's attributes as the browser holds them,
     * read through this realm's native methods: the element
     * stands in the parent proxied document, whose page can
     * replace getAttribute / hasAttribute on the prototype or
     * the element, or make them throw, and the sandbox / allow
     * collection below must not answer through them - a
     * replaced reader answering null, or throwing into the
     * collection's catch, stood the child document under no
     * restriction at all. An attribute the vendor table takes
     * off the element (sandbox) stands only as its encoded
     * scramjet-attr-* stash, decoded here in the form the
     * page patch's stashDecode reads; the two stay in step,
     * as both mirror the vendor stash form. */
    var nativeElementGetAttribute = global.Element &&
      global.Element.prototype.getAttribute;
    var nativeElementHasAttribute = global.Element &&
      global.Element.prototype.hasAttribute;
    var HOST_STASH_ALPHABET =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    function hostStashDecode(value) {
      if (typeof value !== 'string' ||
          value.indexOf('~x:') !== 0) return value;
      try {
        var text = value.slice(3);
        if (text.length % 4 === 1) return value;
        var bytes = new Uint8Array((text.length * 6) >> 3);
        var used = 0;
        var acc = 0;
        var bits = 0;
        for (var i = 0; i < text.length; i++) {
          var v = HOST_STASH_ALPHABET.indexOf(text[i]);
          if (v < 0) return value;
          acc = (acc << 6) | v;
          bits += 6;
          if (bits >= 8) {
            bits -= 8;
            bytes[used++] = (acc >> bits) & 0xff;
          }
        }
        if (used < 5 ||
            (bits && (acc & ((1 << bits) - 1)) !== 0)) {
          return value;
        }
        var payload = bytes.slice(5, used);
        var nonce = bytes.slice(0, 5);
        var state = (0x9e3779b9 ^
          Math.imul(payload.length, 0x85ebca6b)) >>> 0;
        for (var n = 0; n < 5; n++) {
          state = Math.imul(state ^ nonce[n], 0x01000193) >>> 0;
        }
        if (!state) state = 0x9e3779b9;
        for (var j = 0; j < payload.length; j++) {
          state ^= state << 13;
          state ^= state >>> 17;
          state ^= state << 5;
          state >>>= 0;
          payload[j] ^= (state >>> 16) & 0xff;
        }
        return new TextDecoder('utf-8',
          { fatal: true, ignoreBOM: true }).decode(payload);
      } catch (err) {
        return value;
      }
    }
    function hostAttr(el, name) {
      if (!el || !nativeElementGetAttribute) return null;
      var raw = nativeElementGetAttribute.call(el, name);
      if (raw !== null) return raw;
      var stash = nativeElementGetAttribute.call(
        el, 'scramjet-attr-' + name);
      return stash === null ? null : hostStashDecode(stash);
    }
    function hostHasAttr(el, name) {
      if (!el || !nativeElementHasAttribute) return false;
      return nativeElementHasAttribute.call(el, name) ||
        nativeElementHasAttribute.call(el, 'scramjet-attr-' + name);
    }
    var plugin = new ManagedPlugin('yoroxy-patch', []);
    var installed = new WeakSet();
    /* The internal name the controller minted onto an unnamed
     * nested frame's element, by element: the mint is reported
     * on the init context of the document that caused it
     * (mintedFrameName, vendor/scramjet/UPSTREAM.md), and the
     * record is what tells a later document of the same frame
     * that its native window.name is still that internal name
     * rather than a name the page gave or set. Held weakly, so
     * a discarded frame element takes its record with it. */
    var mintedFrameNames = new WeakMap();
    /* The storage namespace of a frame sandboxed without
     * allow-same-origin, by browsing context: such a document
     * is an opaque origin in a browser, so its storage and
     * cookies are neither its address site's nor its
     * embedder's. The vendor storage patches read the
     * namespace off the client (__yoroxySandboxOpaque,
     * vendor/scramjet/UPSTREAM.md); it is minted once per
     * browsing context and held weakly, so the context's
     * documents share one namespace across navigations and
     * two sandboxed frames never share one. The key is the
     * window proxy, which survives a navigation and is a new
     * object when the element is removed and reinserted (a
     * new browsing context, with a fresh opaque origin in a
     * browser): keying by the element let the reinserted
     * frame read the previous context's storage. A tab's top
     * document keys by its tab instead (below). */
    var sandboxOpaqueNamespaces = new WeakMap();
    /* The client of each proxied window, for the patch's
     * isSandboxOpaque judgement on a facade's target window. */
    var clientsByWindow = new WeakMap();
    /* The worker-constructor wrap slot of each proxied window,
     * shared by every patch install in that window (a frame
     * touched in its initial blank document installs there and
     * again in the committed document, and the first install's
     * wrap stands under the second's): the outer wrap marks
     * the address it judged in the slot, and the inner wrap
     * passes that one address through. Held weakly by window
     * and handed over in boot, so the page cannot reach it. */
    var workerWrapStates = new WeakMap();
    /* The worker relay registry every document of the tab
     * shares (boot.workerRelayState): the relay closers of
     * each worker / shared-worker port the patch relayed
     * for, by that object, and the prototypes already
     * carrying the relay-closing terminate / close. Shared
     * across installs because a worker constructed through
     * two installs of one window (initial blank, then
     * committed) stands on the first realm's prototype while
     * the second install registers its relay, and either
     * install's wrapper must find the other's relays. Held
     * weakly by the worker / port and handed over in boot,
     * so the page cannot reach it. */
    var workerRelayState = {
      relays: new WeakMap(), patched: new WeakSet()
    };
    /* Tab visibility for the patch: the tab frame's is-active
     * class is the shell's mark of the front tab (tab-manager.js
     * moves it on a switch), so the plugin watches it and tells
     * each document of the tab whether its tab is in front.
     * Listeners are held by frame element, keyed weakly by
     * document: the listener closure names its document, so a
     * strong set of them would keep every document the pooled
     * element ever carried alive until the next switch, while
     * the WeakMap value stands exactly as long as its document
     * does. The WeakRefs are only the observer's way to walk
     * the documents still standing. */
    var visibilityByFrame = new WeakMap();
    function registerTabVisibility(frameElement, doc, listener) {
      if (!frameElement || !frameElement.classList) return true;
      var entry = visibilityByFrame.get(frameElement);
      if (!entry) {
        entry = { listeners: new WeakMap(), docs: new Set(), observer: null };
        visibilityByFrame.set(frameElement, entry);
        entry.observer = new MutationObserver(function () {
          var visible = frameElement.classList.contains('is-active');
          entry.docs.forEach(function (ref) {
            var held = ref.deref();
            if (!held || !held.defaultView ||
                held.defaultView.document !== held) {
              entry.docs.delete(ref);
              return;
            }
            (entry.listeners.get(held) || []).forEach(function (fn) {
              try { fn(visible); } catch (err) { /* ignore */ }
            });
          });
        });
        entry.observer.observe(frameElement, {
          attributes: true, attributeFilter: ['class']
        });
      }
      /* Dead documents' WeakRefs are dropped here as well as
       * on a switch: a pooled element that never switches
       * would otherwise accumulate one ref per document it
       * ever carried, for the shell's life. */
      entry.docs.forEach(function (ref) {
        var standing = ref.deref();
        if (!standing || !standing.defaultView ||
            standing.defaultView.document !== standing) {
          entry.docs.delete(ref);
        }
      });
      var held = entry.listeners.get(doc);
      if (!held) {
        held = [];
        entry.listeners.set(doc, held);
        entry.docs.add(new WeakRef(doc));
      }
      held.push(listener);
      return frameElement.classList.contains('is-active');
    }
    /* The features a nested frame's embedding can delegate: the
     * prompted features with a Permissions-Policy name, and the
     * unprompted ones the tab delegation names. A cross-origin
     * embed the page did not delegate one of these to does not hold
     * it in an ordinary browser (the default allowlist is 'self',
     * the embedding origin); here every proxied document is the
     * proxy origin, so without this the embed would hold them all. */
    var DELEGATION_FEATURES = Y.config.PERMISSION_FEATURES.filter(
      function (feature) {
        return ['notifications', 'credential-management',
          'device-motion', 'device-orientation',
          'persistent-storage', 'device-enumeration',
          'file-system-access']
          .indexOf(feature) === -1;
      }).concat(['autoplay', 'clipboard-write', 'fullscreen',
        'media-playback-while-not-visible', 'picture-in-picture',
        'web-share']);
    /* The recorded name of a navigation download, read from its
     * disposition the way the page patch reads a download click's
     * (repairRawFilename / starFilename there, in the page realm):
     * a filename* is decoded as the charset it names, and a plain
     * filename carrying raw Shift_JIS or UTF-8 bytes is read back
     * from the byte values it arrived as. The vendor
     * response-header layer rewrites the same forms for the name
     * the browser saves under; the three stay in step, so the
     * recorded name is the saved name. */
    function dispositionFilename(disposition) {
      var star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i
        .exec(disposition);
      if (star) {
        var encoded = star[2].trim().replace(/^"|"$/g, '');
        var bytes = [];
        var ok = true;
        for (var i = 0; i < encoded.length; i++) {
          if (encoded[i] === '%' && /^[0-9a-f]{2}$/i
              .test(encoded.slice(i + 1, i + 3))) {
            bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
            i += 2;
          } else if (encoded.charCodeAt(i) <= 0xff) {
            bytes.push(encoded.charCodeAt(i));
          } else { ok = false; break; }
        }
        if (ok) {
          try {
            var named = new TextDecoder(
              star[1].trim() || 'utf-8', { fatal: true })
              .decode(new Uint8Array(bytes));
            if (named) return named;
          } catch (err) { /* the plain name below */ }
        }
      }
      var plain = /filename\s*=\s*(?:"([^"]*)"|([^;]*))/i
        .exec(disposition);
      if (!plain) return '';
      var value = (plain[1] != null ? plain[1] : plain[2]).trim();
      var raw = true;
      var j;
      for (j = 0; j < value.length; j++) {
        var code = value.charCodeAt(j);
        if (code < 0x20 || code > 0x7e) { raw = false; break; }
      }
      if (raw) return value;
      var rawBytes = [];
      for (j = 0; j < value.length; j++) {
        if (value.charCodeAt(j) > 0xff) return value;
        rawBytes.push(value.charCodeAt(j));
      }
      var readAs = function (label) {
        try {
          return new TextDecoder(label, { fatal: true })
            .decode(new Uint8Array(rawBytes));
        } catch (err) { return null; }
      };
      var utf8 = readAs('utf-8');
      if (utf8 !== null) {
        var peeled = [];
        var control = false;
        for (j = 0; j < utf8.length; j++) {
          var c = utf8.charCodeAt(j);
          if (c > 0xff) { peeled = null; break; }
          if (c >= 0x80 && c <= 0x9f) control = true;
          peeled.push(c);
        }
        if (!control || !peeled) return utf8;
        rawBytes = peeled;
        utf8 = readAs('utf-8');
        if (utf8 !== null) return utf8;
      }
      var sjis = readAs('shift_jis');
      return sjis !== null ? sjis : value;
    }
    plugin.install = function (frame) {
      /* A navigation whose response the browser downloads lands
       * no document, leaving a fresh tab blank and loading for
       * good. The fetch hook sees the response before the browser
       * does; the shell records and announces the download and
       * settles the tab (bridge-proxy.js noteNavigationDownload).
       * What the browser downloads, judged narrowly so a page it
       * would show is never taken for a download: an attachment
       * disposition, or a type it has no viewer for -
       * application/octet-stream, and an application type outside
       * the ones it renders (PDF, JSON, XML and its kin, script).
       * An inline disposition with a file name on such a type
       * downloads under that name. A subframe's own load carries
       * isIframe: its download is recorded and announced, and
       * settles no tab. embed/object loads are not navigations
       * and are not noted here (the page patch loads those
       * itself). The vendor response-header patch in scramjet.js
       * judges the same way to name the saved file
       * (vendor/scramjet/UPSTREAM.md); the two stay in step. */
      try {
        plugin.tap(frame.hooks.fetch.response, function (context, props) {
          try {
            var parsed = context && context.parsed;
            var response = props && props.response;
            if (!parsed || !response) return;
            if (parsed.destination !== 'document' &&
                parsed.destination !== 'iframe' &&
                parsed.destination !== 'frame') return;
            if (!(response.status >= 200 && response.status < 300)) return;
            var disposition = (response.headers &&
              response.headers.get('content-disposition')) || '';
            var essence = ((response.headers &&
              response.headers.get('content-type')) || '')
              .split(';')[0].trim().toLowerCase();
            var renderable = essence === 'application/pdf' ||
              essence === 'application/json' ||
              essence === 'application/xml' ||
              essence === 'application/xhtml+xml' ||
              essence === 'application/javascript' ||
              essence === 'application/ecmascript' ||
              essence === 'application/ld+json' ||
              essence === 'application/manifest+json' ||
              /\+xml$/.test(essence) || /\+json$/.test(essence);
            var downloads = /^\s*attachment\b/i.test(disposition) ||
              essence === 'application/octet-stream' ||
              (essence.indexOf('application/') === 0 && !renderable);
            if (!downloads) return;
            var filename = dispositionFilename(disposition);
            var shell = getShell();
            if (shell && typeof shell.noteNavigationDownload === 'function' &&
                frame.element) {
              shell.noteNavigationDownload({
                opener: contentWindowOf(frame.element),
                url: parsed.url && parsed.url.href,
                filename: filename,
                subframe: parsed.isIframe === true
              });
            }
          } catch (err) { /* the response stands as it was */ }
        });
      } catch (err) { /* no fetch hook: the tab stands as it was */ }
      plugin.tap(frame.hooks.init.post, function (context) {
        var win = context.window;
        try {
          // The window proxy survives navigations; install once per
          // document. The patch claims the document as it starts
          // (markInstalled), so a part-installed document is never
          // patched twice; an attempt that failed before the patch
          // ran can still be retried.
          var doc = win.document;
          if (!doc || installed.has(doc)) return;
          var client = context.client;
          if (client) clientsByWindow.set(win, client);
          var tabTopWin = frame.element ? contentWindowOf(frame.element) || win : win;
          /* The sandbox restrictions on this document, one token
           * list per sandboxed ancestor frame up to the tab's top
           * document. The vendor table takes the sandbox attribute
           * off the frame element (the original kept as its encoded
           * stash), so the tokens are collected here, in the shell
           * realm - through this realm's native attribute reads
           * and the stash decode beside them, never through the
           * parent document's replaceable getAttribute - and
           * enforced by the patch in the page. A frame
           * element that cannot be reached (an opaque srcdoc frame)
           * ends the walk: its sandbox stands natively there. */
          var sandboxRestrictions = [];
          /* The features an ancestor frame's allow list denies
           * outright, on the same walk: an entry naming a feature
           * with the sole allowlist 'none'. Any other entry (a
           * bare feature name, 'self', an origin) delegates it,
           * and the document's own permissions policy, where the
           * browser exposes one, is the patch's other witness.
           * A cross-origin embed - the frame's real origin is not
           * its parent document's - is also denied every
           * delegation feature its allow list does not delegate
           * to it (a bare name, '*', 'src', or its own origin
           * named; 'self' names the parent, not it), as an
           * ordinary browser denies them: the vendor table takes
           * the sandbox attribute off, and every proxied document
           * shares the proxy origin, so the native delegation
           * would otherwise grant a nested embed what its page
           * never delegated. allowfullscreen delegates fullscreen
           * the same way. The tab frame element's own allow list
           * stands over the tab's top document the same way, and
           * through it over every frame in the tab: its 'none'
           * entries are collected below as well, where the walk
           * up to the top document does not reach. Only those
           * entries are taken from it - the shell delegates the
           * rest to the proxied document itself, and no sandbox
           * restriction is read off the tab frame. */
          var delegationDeniedFeatures = [];
          var denyFeature = function (feature) {
            if (delegationDeniedFeatures.indexOf(feature) === -1) {
              delegationDeniedFeatures.push(feature);
            }
          };
          /* One allow list, judged as above: a 'none' entry
           * denies its feature outright, any other entry is
           * returned as the delegation it names. */
          var parseAllow = function (allowValue) {
            var delegated = Object.create(null);
            if (allowValue !== null && allowValue !== undefined) {
              String(allowValue).toLowerCase().split(';')
                .forEach(function (entry) {
                  var tokens = entry.trim().split(/\s+/)
                    .filter(Boolean);
                  if (!tokens.length) return;
                  if (tokens.length === 2 && tokens[1] === "'none'") {
                    denyFeature(tokens[0]);
                    return;
                  }
                  delegated[tokens[0]] = tokens.slice(1);
                });
            }
            return delegated;
          };
          /* The real origin of a proxied window, decoded from its
           * location under this frame's prefix, or null for a
           * document that is not a proxied page (about:blank, a
           * srcdoc frame), which stands on its parent's origin. */
          var realUrlOf = function (w) {
            try {
              var href = w.location.href;
              var parsed = new URL(href);
              if (!frame.prefix ||
                  parsed.pathname.indexOf(frame.prefix) !== 0) {
                return null;
              }
              return Y.urlCodec.decode(
                parsed.pathname.slice(frame.prefix.length));
            } catch (err) {
              return null;
            }
          };
          var realOriginOf = function (w) {
            var url = realUrlOf(w);
            try { return url ? new URL(url).origin : null; }
            catch (err) { return null; }
          };
          var autoplayDelegated = false;
          /* Whether the walk reached the tab's top document (or
           * a frame element it cannot reach, whose sandbox
           * stands natively): a walk cut short by the depth cap
           * or an error leaves outer ancestors unexamined, and
           * their restrictions must not drop silently. */
          var sandboxWalkComplete = win === tabTopWin;
          try {
            var cursor = win;
            for (var depth = 0; cursor && cursor !== tabTopWin && depth < 32;
                 depth++) {
              var frameEl = frameElementOf(cursor);
              if (!frameEl) { sandboxWalkComplete = true; break; }
              var sandboxValue = hostAttr(frameEl, 'sandbox');
              if (sandboxValue !== null) {
                sandboxRestrictions.push(String(sandboxValue).toLowerCase()
                  .split(/\s+/).filter(Boolean));
              }
              var delegated = parseAllow(hostAttr(frameEl, 'allow'));
              if (hostHasAttr(frameEl, 'allowfullscreen')) {
                delegated.fullscreen = delegated.fullscreen || [];
              }
              /* The legacy delegation attributes beside
               * allowfullscreen: allowpaymentrequest delegates
               * payment, allowusermedia camera and microphone. */
              if (hostHasAttr(frameEl, 'allowpaymentrequest')) {
                delegated.payment = delegated.payment || [];
              }
              if (hostHasAttr(frameEl, 'allowusermedia')) {
                delegated.camera = delegated.camera || [];
                delegated.microphone = delegated.microphone || [];
              }
              var childOrigin = realOriginOf(cursor);
              var cursorParent = parentOf(cursor);
              var parentOrigin = cursorParent && cursorParent !== cursor
                ? realOriginOf(cursorParent) : null;
              if (childOrigin && parentOrigin &&
                  childOrigin !== parentOrigin) {
                DELEGATION_FEATURES.forEach(function (feature) {
                  var tokens = delegated[feature];
                  var held = !!tokens && (tokens.length === 0 ||
                    tokens.indexOf('*') !== -1 ||
                    tokens.indexOf('src') !== -1 ||
                    tokens.indexOf("'src'") !== -1 ||
                    tokens.indexOf(childOrigin) !== -1);
                  if (!held) denyFeature(feature);
                  else if (feature === 'autoplay') {
                    autoplayDelegated = true;
                  }
                });
              }
              if (!cursorParent || cursorParent === cursor) {
                sandboxWalkComplete = true;
                break;
              }
              cursor = cursorParent;
              if (cursor === tabTopWin) sandboxWalkComplete = true;
            }
          } catch (err) { /* folded below when the walk fell short */ }
          if (!sandboxWalkComplete) {
            /* An unexamined ancestor may carry sandbox="" or
             * deny every delegation: fold to the restriction
             * side. The empty list restricts everything and
             * dominates every collected list, so it stands
             * alone; no delegation feature stands either. */
            sandboxRestrictions.length = 0;
            sandboxRestrictions.push([]);
            DELEGATION_FEATURES.forEach(denyFeature);
            autoplayDelegated = false;
          }
          try {
            if (frame.element) {
              parseAllow(hostAttr(frame.element, 'allow'));
            }
          } catch (err) { /* the tab frame's list stands unread */ }
          /* The restrictions this tab itself was opened under,
           * inherited from the sandboxed document that opened it
           * without allow-popups-to-escape-sandbox (bridge-proxy.js
           * records them on the tab): they stand over the tab's
           * top document and accumulate into every frame in it,
           * as the sandboxing flags of an auxiliary context do.
           * Copies, so the tab's lists are not reachable or
           * mutable through this document's boot. */
          try {
            var inherited = frame.element &&
              frame.element.__yoroxyTab &&
              frame.element.__yoroxyTab.sandboxRestrictions;
            if (Array.isArray(inherited) &&
                !sandboxRestrictions.some(function (list) {
                  return list.length === 0;
                })) {
              inherited.forEach(function (list) {
                if (Array.isArray(list)) {
                  sandboxRestrictions.push(list.slice());
                }
              });
            }
          } catch (err) { /* no inherited restrictions stand */ }
          /* A sandbox list without allow-same-origin at any level
           * makes this document opaque for storage and cookies:
           * mark the client before the patch (and any page script)
           * runs in it, so the vendor namespace decision - made
           * when storage is used, from the document as it then
           * stands - names this frame's own namespace, never the
           * embedder's or the address site's. A document no list
           * makes opaque clears a mark an earlier document of the
           * frame left, as removing the sandbox attribute and
           * navigating does. */
          try {
            client.__yoroxySandboxRestricted =
              sandboxRestrictions.length > 0;
            var sandboxOpaque = sandboxRestrictions.some(function (list) {
              return list.indexOf('allow-same-origin') === -1;
            });
            if (!sandboxOpaque) {
              client.__yoroxySandboxOpaque = null;
            } else {
              var opaqueFrameEl = frameElementOf(win);
              /* A tab's top document keys its namespace to the
               * tab, not the element: tab elements are pooled
               * and reused for later tabs, which must not read
               * an earlier restricted tab's entries. The
               * namespace stands on the tab record itself, so
               * the shell can land a copied session under it
               * (container-scramjet.js adoptSession) and a
               * duplicate or reopen, a new record, mints its
               * own instead of sharing this tab's local
               * storage. A nested frame's namespace stands in
               * the WeakMap by its window, as before. */
              var opaqueTab = opaqueFrameEl &&
                opaqueFrameEl.__yoroxyTab
                ? opaqueFrameEl.__yoroxyTab : null;
              var opaqueKey = opaqueTab || win;
              var opaqueNamespace = opaqueTab
                ? opaqueTab.sandboxNamespace || null
                : sandboxOpaqueNamespaces.get(opaqueKey);
              if (!opaqueNamespace) {
                var opaqueBytes = new Uint8Array(16);
                try {
                  global.crypto.getRandomValues(opaqueBytes);
                } catch (err) {
                  for (var b = 0; b < opaqueBytes.length; b++) {
                    opaqueBytes[b] = Math.floor(Math.random() * 256);
                  }
                }
                opaqueNamespace = 'null@sandbox@' +
                  Array.prototype.map.call(opaqueBytes, function (byte) {
                    return ('0' + byte.toString(16)).slice(-2);
                  }).join('');
                if (opaqueTab) {
                  opaqueTab.sandboxNamespace = opaqueNamespace;
                } else if (opaqueKey) {
                  sandboxOpaqueNamespaces.set(opaqueKey,
                    opaqueNamespace);
                }
              }
              client.__yoroxySandboxOpaque = opaqueNamespace;
            }
          } catch (err) { /* the namespace stands as it was */ }
          /* Whether audible autoplay stands for this document
           * before any interaction in it: the user has interacted
           * with a document of this real origin in this shell, or
           * every cross-origin embedding of it delegated autoplay
           * (autoplayDelegated, with no level denying it). The
           * patch adds interaction in the document itself. */
          /* A document that is not itself a proxied page (about:blank,
           * srcdoc) stands on the nearest proxied ancestor's origin,
           * as it does natively. */
          var effectiveOriginOf = function (w) {
            var node = w;
            for (var i = 0; node && i < 32; i++) {
              var origin = realOriginOf(node);
              if (origin) return origin;
              var nodeParent = parentOf(node);
              if (!nodeParent || nodeParent === node) break;
              node = nodeParent;
            }
            return null;
          };
          var documentOrigin = effectiveOriginOf(win);
          /* The ancestor origins location.ancestorOrigins
           * answers: each ancestor document up to the tab's top
           * document, nearest first, an about: ancestor standing
           * on its embedder's origin and a sandboxed-opaque
           * ancestor (its own frame element's list, or one above
           * it, without allow-same-origin) as 'null'. The shell
           * above the tab is not an ancestor a site sees. */
          var ancestorOrigins = [];
          try {
            var chain = [];
            var anc = context.isTopLevel ? null : parentOf(win);
            var chainComplete = !anc;
            for (var ai = 0; anc && anc !== win && ai < 32; ai++) {
              chain.push(anc);
              if (anc === tabTopWin) { chainComplete = true; break; }
              var ancParent = parentOf(anc);
              if (!ancParent || ancParent === anc) {
                chainComplete = true;
                break;
              }
              anc = ancParent;
            }
            var opaqueAbove = false;
            var opaqueByIndex = chain.map(function () { return false; });
            for (var ci = chain.length - 1; ci >= 0; ci--) {
              var ancEl = frameElementOf(chain[ci]);
              var ancSandbox = ancEl && ancEl !== frame.element
                ? hostAttr(ancEl, 'sandbox') : null;
              if (ancSandbox !== null &&
                  String(ancSandbox).toLowerCase().split(/\s+/)
                    .indexOf('allow-same-origin') === -1) {
                opaqueAbove = true;
              }
              opaqueByIndex[ci] = opaqueAbove;
            }
            /* A chain cut short by the cap leaves an outer
             * ancestor unexamined: it may be sandboxed opaque,
             * in which case a browser names every ancestor
             * 'null', so the truncated list names none either.
             * Its length still stops at the cap - a
             * compatibility answer, not a gate. */
            ancestorOrigins = chain.map(function (node, index) {
              return !chainComplete || opaqueByIndex[index]
                ? 'null' : effectiveOriginOf(node) || 'null';
            });
          } catch (err) { ancestorOrigins = []; }
          /* An about: document (about:blank, about:srcdoc) stands
           * on its embedder: the patch judges its navigation by
           * its sandbox restrictions alone, and resolves its
           * relative references against the nearest proxied
           * ancestor's real address, as a browser resolves a
           * srcdoc document's against its embedder. The address
           * is read as this document starts, so a later embedder
           * navigation does not move the base under it. */
          var aboutDocument = false;
          var documentBaseUrl = null;
          try {
            aboutDocument = /^about:/i.test(win.location.href);
          } catch (err) { /* not an about: document */ }
          if (aboutDocument) {
            var baseNode = parentOf(win);
            for (var bi = 0; baseNode && bi < 32; bi++) {
              documentBaseUrl = realUrlOf(baseNode);
              if (documentBaseUrl) break;
              var baseParent = parentOf(baseNode);
              if (!baseParent || baseParent === baseNode) break;
              baseNode = baseParent;
            }
          }
          /* The cookie context of this document, judged once as it
           * starts and marked on the client for the vendor
           * document.cookie and WebSocket judges: a nested
           * document embedded cross-site, or nested under a
           * cross-site frame (the $tp=1 its address was written
           * with), stands in a third-party context, where a
           * browser reads and carries SameSite=None with Secure
           * only. The boot copy lets the patch mark the
           * navigations and addresses it writes itself. */
          var cookieTopOrigin = effectiveOriginOf(tabTopWin);
          var cookieThirdParty = false;
          if (!context.isTopLevel) {
            var inheritedThird = false;
            try {
              inheritedThird = new URL(win.location.href)
                .searchParams.get('$tp') === '1';
            } catch (err) { /* no address to read the mark from */ }
            /* The site judge is the vendor cookie judge's own
             * (registrable domain, Public Suffix List included),
             * reached through the controller so the list stands
             * in scramjet.js alone. With no judge to ask, a
             * nested document stands third-party. */
            var siteOfOrigin = frame.controller &&
              frame.controller.yoroxySiteOfOrigin;
            cookieThirdParty = inheritedThird || !siteOfOrigin ||
              siteOfOrigin(cookieTopOrigin) !==
                siteOfOrigin(documentOrigin);
          }
          try {
            if (client) {
              client.__yoroxyCrossSiteEmbedded = cookieThirdParty;
              client.__yoroxySubframe = !context.isTopLevel;
            }
          } catch (err) { /* the marks stand as they were */ }
          var autoplayAllowed =
            (!!documentOrigin && interactedOrigins.has(documentOrigin)) ||
            (autoplayDelegated &&
              delegationDeniedFeatures.indexOf('autoplay') === -1);
          /* Record interaction with this document's real origin for
           * later documents of the same site. The listener is the
           * plugin's own, in the shell realm; a page cannot read it
           * back off the document. */
          try {
            var recordInteraction = function (ev) {
              if (!ev.isTrusted) return;
              var origin = effectiveOriginOf(win);
              if (origin) interactedOrigins.add(origin);
            };
            win.addEventListener('pointerdown', recordInteraction, true);
            win.addEventListener('keydown', recordInteraction, true);
          } catch (err) { /* autoplay stays gated to this document */ }
          /* The frame's page-visible window.name as this document
           * starts, and its minted internal name when it has one:
           * a mint reported on this init is recorded against the
           * frame element, and a native name still equal to the
           * recorded mint reads as '' to the page, while any
           * other native name is the page's own (given on the
           * element, or set by an earlier document of the frame,
           * as window.name persists across navigations). */
          var frameElement = frameElementOf(win);
          if (context.mintedFrameName && frameElement) {
            try {
              mintedFrameNames.set(frameElement, frameElement.name);
              recordMintedName(frameElement.name, frameElement);
            } catch (err) { /* the name stands unrecorded */ }
          }
          var mintedFrameName = frameElement
            ? mintedFrameNames.get(frameElement) || null : null;
          if (mintedFrameName && frameElement.name !== mintedFrameName) {
            mintedFrameName = null;
          }
          var nativeWindowName = '';
          try { nativeWindowName = String(win.name || ''); }
          catch (err) { /* unreadable: no name */ }
          /* This document's referrer, judged once as it starts
           * for document.referrer in the patch: the vendor trap
           * answers from a per-client history a same-frame
           * navigation does not carry across, so it stands
           * empty there. The source is the one the navigation
           * itself named - the $rfs a planned navigation or a
           * redirect stands under (an empty one names none, a
           * plain one is not read, as in the service worker),
           * else the browser's own referrer for this document
           * read through the native getter and decoded from
           * its proxied form (a shell or address-bar navigation
           * names no proxied source and answers empty) - and
           * the policy is the $rfp the address carries, judged
           * by the same rules the service worker judges the
           * Referer header by, so the two never disagree: the
           * default strict-origin-when-cross-origin, a
           * same-origin source in full without its fragment, a
           * cross-origin one truncated to its origin where the
           * policy asks, a downgrade naming none, and an
           * unrecognised policy dropped to the default, the
           * same token set the service worker parse judges. */
          var documentReferrer = '';
          try {
            var here = new URL(win.location.href);
            var source = null;
            var rfs = here.searchParams.get('$rfs');
            if (rfs === '') source = '';
            else if (rfs && rfs.indexOf('~') === 0) {
              source = Y.urlCodec.decode(rfs);
            } else if (nativeReferrerGetter) {
              var nativeReferrer = nativeReferrerGetter.call(doc);
              if (nativeReferrer) {
                var refUrl = new URL(nativeReferrer);
                if (frame.prefix &&
                    refUrl.pathname.indexOf(frame.prefix) === 0) {
                  source = Y.urlCodec.decode(
                    refUrl.pathname.slice(frame.prefix.length));
                }
              }
            }
            if (source) {
              var src = new URL(source);
              var targetOrigin = documentOrigin;
              var targetProtocol = targetOrigin
                ? new URL(targetOrigin).protocol : null;
              if (/^https?:$/.test(src.protocol) && targetOrigin) {
                var policy = here.searchParams.get('$rfp');
                if ([
                  'no-referrer', 'no-referrer-when-downgrade',
                  'same-origin', 'origin', 'strict-origin',
                  'origin-when-cross-origin',
                  'strict-origin-when-cross-origin', 'unsafe-url',
                ].indexOf(policy) === -1) {
                  policy = 'strict-origin-when-cross-origin';
                }
                var downgrade = src.protocol === 'https:' &&
                  targetProtocol === 'http:';
                var sameOrigin = src.origin === targetOrigin;
                src.hash = '';
                var full = src.href;
                var originForm = src.origin + '/';
                switch (policy) {
                  case 'no-referrer-when-downgrade':
                    documentReferrer = downgrade ? '' : full;
                    break;
                  case 'same-origin':
                    documentReferrer = sameOrigin ? full : '';
                    break;
                  case 'origin':
                    documentReferrer = originForm;
                    break;
                  case 'strict-origin':
                    documentReferrer = downgrade ? '' : originForm;
                    break;
                  case 'origin-when-cross-origin':
                    documentReferrer = sameOrigin ? full : originForm;
                    break;
                  case 'strict-origin-when-cross-origin':
                    documentReferrer = sameOrigin ? full
                      : downgrade ? '' : originForm;
                    break;
                  case 'unsafe-url':
                    documentReferrer = full;
                    break;
                  default:
                    documentReferrer = '';
                }
              }
            }
          } catch (err) { documentReferrer = ''; }
          win.__yoroxyPatchBoot = {
            shell: getShell(),
            workerTransportToken: frame.controller
              ? frame.controller.yoroxyWorkerTransportToken || null
              : null,
            workerWrapState: (function () {
              var state = workerWrapStates.get(win);
              if (!state) {
                state = {
                  Worker: { passThrough: null },
                  SharedWorker: { passThrough: null }
                };
                workerWrapStates.set(win, state);
              }
              return state;
            })(),
            workerRelayState: workerRelayState,
            registerTabVisibility: function (listener) {
              return registerTabVisibility(frame.element, doc, listener);
            },
            tabVisibleNow: function () {
              return !frame.element || !frame.element.classList ||
                frame.element.classList.contains('is-active');
            },
            initialWindowName: mintedFrameName &&
              nativeWindowName === mintedFrameName
              ? '' : nativeWindowName,
            mintedFrameName: mintedFrameName,
            isMintedFrameName: function (name) {
              return isMintedName(name);
            },
            framePrefix: frame.prefix,
            /* This plugin runs in the controller-host document,
             * which stands on the app origin itself. */
            appOrigin: global.location.origin,
            /* A copy: the patch holds it in a closure in the page
             * realm, and the shell's list must not be reachable or
             * mutable through it. */
            permissionFeatures: Y.config.PERMISSION_FEATURES.slice(),
            /* The vendor attribute table's names, read from
             * the table itself ($scramjet.htmlRules) as plain
             * data, so the patch's insertion gate judges the
             * names the rewriter rewrites. Null where the
             * table cannot be read; the gate then judges
             * every name. */
            htmlRuleAttrs: (function () {
              try {
                var rules = global.$scramjet &&
                  global.$scramjet.htmlRules;
                if (!Array.isArray(rules)) return null;
                var names = [];
                rules.forEach(function (rule) {
                  Object.keys(rule).forEach(function (key) {
                    if (key !== 'fn') names.push(key);
                  });
                });
                return names;
              } catch (err) {
                return null;
              }
            })(),
            codecEncode: Y.urlCodec.encode,
            codecDecode: Y.urlCodec.decode,
            markInstalled: function () { installed.add(doc); },
            reportInstallFailure: function (count) {
              if (global.console) {
                global.console.warn('[Yoroxy] patch install: ' +
                  count + ' gated API(s) failed to install in ' +
                  'a proxied document');
              }
            },
            sandboxRestrictions: sandboxRestrictions,
            delegationDeniedFeatures: delegationDeniedFeatures,
            aboutDocument: aboutDocument,
            documentBaseUrl: documentBaseUrl,
            documentReferrer: documentReferrer,
            autoplayAllowed: autoplayAllowed,
            initiatorOrigin: documentOrigin,
            topOrigin: cookieTopOrigin,
            cookieThirdParty: cookieThirdParty,
            siteOfOrigin: frame.controller
              ? frame.controller.yoroxySiteOfOrigin || null
              : null,
            tabTop: tabTopWin,
            getLocation: function (obj) { return obj.location; },
            getParent: function (obj) { return parentOf(obj); },
            /* The vendor judge itself, kept apart from the
             * patch judge registered over it below: the
             * patch's pending judgement asks the vendor
             * judge first and replaces only a real window it
             * hands back, so the two never call each other
             * in a circle. A repeated install in a document
             * standing on the same client keeps the vendor
             * judge the first install recorded. */
            judgeWindow: function (w) {
              var judge = client &&
                (client.__yoroxyVendorJudgeWindow ||
                  client.__yoroxyJudgeWindow);
              return judge ? judge(w) : w;
            },
            registerWindowFacade: function (fn, handleFacadeFor,
                judgeWindowRoute) {
              if (!client) return;
              client.__yoroxyWrapWindow = fn;
              client.__yoroxyHandleFacade = handleFacadeFor;
              /* The vendor contentWindow, window.open and
               * message-source routes judge through
               * __yoroxyJudgeWindow: the patch judge stands
               * there, so a pending child's real window is
               * handed out on none of them. */
              if (judgeWindowRoute && client.__yoroxyJudgeWindow &&
                  client.__yoroxyJudgeWindow !== judgeWindowRoute) {
                if (!client.__yoroxyVendorJudgeWindow) {
                  client.__yoroxyVendorJudgeWindow =
                    client.__yoroxyJudgeWindow;
                }
                client.__yoroxyJudgeWindow = judgeWindowRoute;
              }
            },
            registerPendingFacade: function (w, facade, doc) {
              if (w && facade && doc && !pendingFacades.has(w)) {
                pendingFacades.set(w, { facade: facade, doc: doc });
              }
            },
            claimDefaultViewGetter: function (proto, native, judge) {
              var entry = defaultViewGetters.get(proto);
              if (entry) {
                entry.judge = judge;
                return null;
              }
              defaultViewGetters.set(proto,
                { native: native, judge: judge });
              return native;
            },
            defaultViewFor: function (proto, doc) {
              var entry = defaultViewGetters.get(proto);
              if (!entry) return null;
              var realWin = entry.native.call(doc);
              if (!realWin) return null;
              var pending = pendingFacades.get(realWin);
              if (pending && pending.doc === doc) {
                return pending.facade;
              }
              return entry.judge(realWin);
            },
            /* A facade's recipient-origin reader for the vendor
             * postMessage judge, in the shared box's WeakMap:
             * the facade itself carries no readable origin. */
            registerFacadeOrigin: function (facade, readOrigin) {
              if (!client || !client.box) return;
              var origins = client.box.__yoroxyFacadeOrigins ||
                (client.box.__yoroxyFacadeOrigins = new WeakMap());
              origins.set(facade, readOrigin);
            },
            /* Whether a message envelope's source token stands
             * registered in the shared box (the vendor
             * postMessage module registers it as it envelopes):
             * the facade postMessage routes pass an envelope
             * through only where this stands, so a forged
             * envelope shape is enveloped as the page's data
             * instead of naming its own origin. The token is
             * not consumed here; the recipient's message event
             * resolves and drops it. */
            hasMessageSource: function (token) {
              var sources = client && client.box &&
                client.box.__yoroxyMessageSources;
              return !!(sources && sources.has(token));
            },
            tabIdOfWindow: function (w) {
              var el = frameElementOf(w);
              return el && nativeElementGetAttribute
                ? nativeElementGetAttribute.call(el, 'data-tab-id')
                : null;
            },
            /* Whether the document in w stands sandbox-opaque:
             * the client mark where this tab's plugin injected
             * it, and for a frame of another tab - whose client
             * stands in that tab's plugin, out of this one's
             * reach - the sandbox lists on its frame elements
             * up to the tab element, with the restrictions that
             * tab itself inherited. A window standing in no tab
             * answers opaque: nothing readable stands there. */
            isSandboxOpaque: function (w) {
              var target = clientsByWindow.get(w);
              if (target) return !!target.__yoroxySandboxOpaque;
              var node = w;
              for (var depth = 0; node && depth < 32; depth++) {
                var el = frameElementOf(node);
                if (el) {
                  var sandbox = hostAttr(el, 'sandbox');
                  if (sandbox !== null &&
                      String(sandbox).toLowerCase().split(/\s+/)
                        .filter(Boolean)
                        .indexOf('allow-same-origin') === -1) {
                    return true;
                  }
                  var tab = el.__yoroxyTab;
                  if (tab) {
                    var inherited = tab.sandboxRestrictions;
                    return Array.isArray(inherited) &&
                      inherited.some(function (list) {
                        return Array.isArray(list) &&
                          list.indexOf('allow-same-origin') === -1;
                      });
                  }
                }
                var parent = parentOf(node);
                if (!parent || parent === node) break;
                node = parent;
              }
              return true;
            },
            getFrames: function (w) {
              return nativeFramesGetter ? nativeFramesGetter.call(w) : w.frames;
            },
            /* The real address of a window in any tab: a
             * document's own decoding reads only its tab's
             * frame prefix, so the prefix stands derived from
             * the window's own proxied path - the same three
             * segments this tab's prefix stands in - and the
             * codec reads the rest, as it reads this tab's.
             * Null where no proxied web document stands there. */
            realUrlOfWindow: function (w) {
              try {
                var here = new URL(w.location.href);
                if (here.origin !== global.location.origin) return null;
                var parts = here.pathname.split('/');
                var own = String(frame.prefix || '').split('/');
                if (parts.length < 5 || !parts[1] ||
                    parts[1] !== own[1] || !parts[2] || !parts[3]) {
                  return null;
                }
                var prefix = '/' + parts[1] + '/' + parts[2] + '/' +
                  parts[3] + '/';
                var decoded = Y.urlCodec.decode(
                  here.pathname.slice(prefix.length));
                var parsed = new URL(decoded);
                if (parsed.protocol !== 'http:' &&
                    parsed.protocol !== 'https:') return null;
                var frag = here.hash ? here.hash.slice(1) : '';
                var realFrag = frag.slice(0, 3) === '%7E'
                  ? '~' + frag.slice(3)
                  : /^%25(?:25)*7E/.test(frag)
                    ? '%' + frag.slice(3) : frag;
                return decoded + (here.hash ? '#' + realFrag : '');
              } catch (err) {
                return null;
              }
            },
            /* The frame prefix of the tab a window stands in,
             * from its own proxied path or an ancestor's - a
             * blank or srcdoc frame stands under its tab's
             * prefix all the same. Null where no ancestor
             * stands on a proxied path. */
            framePrefixOfWindow: function (w) {
              var own = String(frame.prefix || '').split('/');
              var node = w;
              for (var depth = 0; node && depth < 32; depth++) {
                try {
                  var here = new URL(node.location.href);
                  if (here.origin === global.location.origin) {
                    var parts = here.pathname.split('/');
                    if (parts.length >= 5 && parts[1] === own[1] &&
                        parts[2] && parts[3]) {
                      return '/' + parts[1] + '/' + parts[2] + '/' +
                        parts[3] + '/';
                    }
                  }
                } catch (err) { /* the ancestor stands */ }
                var parent = parentOf(node);
                if (!parent || parent === node) break;
                node = parent;
              }
              return null;
            },
            nativePostMessage: function (w, message, target, transfer) {
              w.postMessage(message, target, transfer);
            },
            handlePostMessage: function (handle, message, target, transfer) {
              handle.postMessage(message, target, transfer);
            },
            nativeAssign: function (win, url) { win.location.assign(url); },
            nativeReplace: function (win, url) { win.location.replace(url); },
            setHash: function (win, hash) { win.location.hash = hash; },
            isTopLevel: !!context.isTopLevel,
            ancestorOrigins: ancestorOrigins,
            nativeSetAttribute: client && client.natives
              ? function (el, name, value) {
                  return client.natives.call('Element.prototype.setAttribute', el, name, value);
                }
              : null,
            nativeGetAttribute: client && client.natives
              ? function (el, name) {
                  return client.natives.call('Element.prototype.getAttribute', el, name);
                }
              : null,
            nativeRemoveAttribute: client && client.natives
              ? function (el, name) {
                  return client.natives.call('Element.prototype.removeAttribute', el, name);
                }
              : null,
            nativeGetAttributeNames: client && client.natives
              ? function (el) {
                  return client.natives.call('Element.prototype.getAttributeNames', el);
                }
              : null,
            /* The raw text-node data setter and appendChild the
             * XMLSerializer scrub writes a clone with: the
             * vendor-hooked forms rewrite a script or style
             * text and an inserted destination a second time,
             * where the clone must stand as the page wrote it.
             * The descriptor stands in the client's cache as
             * the vendor's own raw writes read it. */
            nativeSetNodeData: client && client.descriptors &&
                client.descriptors.store
              ? function (node, text) {
                  var desc = client.descriptors
                    .store['CharacterData.prototype.data'];
                  if (desc && desc.set) {
                    return desc.set.call(node, text);
                  }
                  return null;
                }
              : null,
            nativeGetNodeData: client && client.descriptors &&
                client.descriptors.store
              ? function (node) {
                  var desc = client.descriptors
                    .store['CharacterData.prototype.data'];
                  if (desc && desc.get) {
                    return desc.get.call(node);
                  }
                  return null;
                }
              : null,
            nativeAppendChild: client && client.natives
              ? function (parent, child) {
                  return client.natives.call(
                    'Node.prototype.appendChild', parent, child);
                }
              : null,
            /* The worker relay's port and socket calls in
             * native form: the hooked MessagePort methods
             * answer only for the vendor's wrapped port, and
             * the relay holds the real one. Each native is
             * taken from the store as the boot stands, before
             * the patch wraps MessagePort.prototype.close for
             * the relay registry: a store lookup after that
             * would answer the wrapper itself. */
            nativePortPostMessage: (function () {
              var fn = client && client.natives &&
                client.natives.store
                ? client.natives.store[
                    'MessagePort.prototype.postMessage'] : null;
              return typeof fn === 'function'
                ? function (port, message, transfer) {
                    return fn.call(port, message, transfer);
                  }
                : null;
            })(),
            nativePortClose: (function () {
              var fn = client && client.natives &&
                client.natives.store
                ? client.natives.store[
                    'MessagePort.prototype.close'] : null;
              return typeof fn === 'function'
                ? function (port) { return fn.call(port); }
                : null;
            })(),
            nativePortStart: (function () {
              var fn = client && client.natives &&
                client.natives.store
                ? client.natives.store[
                    'MessagePort.prototype.start'] : null;
              return typeof fn === 'function'
                ? function (port) { return fn.call(port); }
                : null;
            })(),
            /* Shape getters and query methods in native form,
             * for the patch's judgements over wrapped and real
             * nodes alike. The method natives are taken from
             * the store as the boot stands. */
            nativeDescriptorGet: client && client.descriptors &&
                client.descriptors.store
              ? function (path, obj) {
                  var desc = client.descriptors.store[path];
                  if (!desc || typeof desc.get !== 'function') {
                    throw new TypeError('Illegal invocation');
                  }
                  return desc.get.call(obj);
                }
              : null,
            nativeMethodCall: (function () {
              if (!client || !client.natives ||
                  !client.natives.store) return null;
              var cache = {};
              [
                'Element.prototype.querySelectorAll',
                'Document.prototype.querySelectorAll',
                'DocumentFragment.prototype.querySelectorAll',
                'Element.prototype.getElementsByTagName',
                'Document.prototype.getElementsByTagName'
              ].forEach(function (path) {
                var fn = client.natives.store[path];
                if (typeof fn === 'function') cache[path] = fn;
              });
              return function (path, obj, args) {
                var fn = cache[path];
                if (!fn) throw new TypeError('Illegal invocation');
                return fn.apply(obj, args);
              };
            })(),
            nativeNodeRemove: (function () {
              if (!client || !client.natives ||
                  !client.natives.store) return null;
              var cache = {};
              [
                'Element.prototype.remove',
                'CharacterData.prototype.remove',
                'DocumentType.prototype.remove'
              ].forEach(function (path) {
                var fn = client.natives.store[path];
                if (typeof fn === 'function') cache[path] = fn;
              });
              return function (type, node) {
                var path = type === 1
                  ? 'Element.prototype.remove'
                  : type === 10 ? 'DocumentType.prototype.remove'
                  : 'CharacterData.prototype.remove';
                var fn = cache[path];
                if (!fn) throw new TypeError('Illegal invocation');
                return fn.call(node);
              };
            })(),
            nativeWorkerPostMessage: (function () {
              var fn = client && client.natives &&
                client.natives.store
                ? client.natives.store[
                    'Worker.prototype.postMessage'] : null;
              return typeof fn === 'function'
                ? function (worker, message, transfer) {
                    return fn.call(worker, message, transfer);
                  }
                : null;
            })(),
            nativeGetOwnPropertyDescriptor: function (obj, key) {
              return Object.getOwnPropertyDescriptor(obj, key);
            },
            /* The declaration accessors the patch defines store
             * through the native setProperty: the vendor-hooked one
             * would rewrite the already-rewritten value a second
             * time and turn a fragment-only reference into a
             * proxied document address. */
            nativeCssSetProperty: client && client.natives
              ? function (decl, name, value) {
                  return client.natives.call('CSSStyleDeclaration.prototype.setProperty', decl, name, value);
                }
              : null,
            nativeCssGetPropertyValue: client && client.natives
              ? function (decl, name) {
                  return client.natives.call('CSSStyleDeclaration.prototype.getPropertyValue', decl, name);
                }
              : null,
            /* A Typed OM value read back in real form is rebuilt
             * through the native parse / constructor, for the
             * same reason: the hooked forms rewrite the address
             * back into proxied form. */
            nativeCssStyleValueParse: client && client.natives
              ? function (name, text) {
                  return client.natives.call('CSSStyleValue.parse', win.CSSStyleValue, name, text);
                }
              : null,
            /* The constructor as it stands before the patch
             * replaces it: a natives lookup after the patch
             * installs would answer the patch's own rewriting
             * constructor. */
            nativeCssUnparsedValue: (function () {
              var Ctor = win.CSSUnparsedValue;
              return typeof Ctor === 'function'
                ? function (members) { return new Ctor(members); }
                : null;
            })()
          };
          /* The patch runs in the page realm, rewritten like a
           * page script; evalPatch reuses the last rewritten form
           * where the rewrite inputs match (above). */
          evalPatch(context, win);
          installed.add(doc);
        } catch (err) {
          if (global.console) global.console.warn('[Yoroxy] patch install failed: ' +
            (err && err.name || 'Error'));
        } finally {
          try { delete win.__yoroxyPatchBoot; } catch (err) { /* ignore */ }
        }
      });
    };
    return plugin;
  }

  Y.createScramjetPatchPlugin = createScramjetPatchPlugin;
})(window);
