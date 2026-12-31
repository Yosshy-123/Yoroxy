/*
 * Fixture "target" site used by the E2E suite to exercise proxied-page
 * behaviour (links, forms, window.open, favicons, XSS-shaped input, slow
 * responses, etc). Deliberately dependency-free (plain node:http and
 * node:https) so the test suite doesn't need a build step.
 *
 * The same routes stand on two loopback listeners: plain http on
 * PORT and https on an ephemeral port (tls-cert.mjs, self-signed
 * for 127.0.0.1), whose port the health route reports as
 * tlsPort. The https listener exists so a proxied https
 * destination is exercised at all: the transport verifies the
 * certificate against its bundled CA bundle, trusts no test CA
 * and offers no route to hand it one, so the proxied navigation
 * fails verification and lands on the TLS error page (NEW-T117).
 * An https success path cannot be closed locally without
 * weakening that verification, so none is claimed here or in
 * README.md's testing section.
 *
 * GET /__test/health returns a JSON list of every route below, so a test
 * (or a human) can confirm the fixture matches this file without reading
 * the source.
 *
 * ROUTES below is the single route table: each entry carries the
 * handler dispatch calls for its path, so the health list and the
 * dispatch cannot drift apart (JSON.stringify drops the handler
 * functions from the health response). A path may state its query
 * shape ('/search?q='); dispatch matches the pathname before '?'.
 * The method states the route's method in the health list; dispatch
 * matches the pathname alone, as it always has, except '/' which
 * answers GET only. The pages are in http-helpers.mjs and
 * routes/*.mjs.
 */
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { BLUE_PNG, GREEN_PNG, RED_PNG, escapeHtml, page, send } from './http-helpers.mjs';
import { FIXTURE_TLS_CERT, FIXTURE_TLS_KEY } from './tls-cert.mjs';
import { handleHome, handleSlow } from './routes/home.mjs';
import {
  handleXssTitle,
  handleXssFavicon,
  handleTopProbe,
  handleReachProbe,
  handleCspProbe,
  handleExposureProbe,
  handleMsgProbe,
} from './routes/probes.mjs';
import { handleIconSized, handleFaviconPage, handleFaviconHeadersPage, handleTitlePage } from './routes/icons.mjs';
import { handleUiAttack } from './routes/ui-attack.mjs';
import { handleFind, handleFindInner } from './routes/find.mjs';
import {
  handleCompatPage,
  handleCompatHeaders,
  handleCompatSetCookies,
  handleCompatState,
  handleCompatReset,
  handleCompatSse,
  handleCompatHoldPage,
  handleCompatHoldFrame,
  handleCompatHoldWorkerScript,
  handleCompatSseHold,
  handleCompatStreamHold,
  handleCompatUpload,
  handleCompatUpgrade,
  handleCompatUnicodePage,
  handleCompatUnicodeFile,
  handleCompatSjisName,
  handleCompatStarName,
  handleCompatSjisPage,
  handleCompatEcho,
  handleCompatRedirect,
  handleCompatWorkerScript,
  handleCompatImportedScript,
  handleCompatModuleWorkerScript,
  handleCompatImportedModule,
  handleCompatSharedWorkerScript,
  handleCompatSetNoneCookies,
  handleCompatOpenerPage,
  handleCompatPopupPage,
} from './routes/compat.mjs';
import {
  handleMediaFile,
  handleMediaInner,
  handleMediaProbe,
} from './routes/media.mjs';
import {
  handleMetaRefreshDelayed,
  handleFragmentLinks,
  handleFragmentTarget,
  handleFragmentAnchors,
  handleFragmentAnchorTarget,
  handleMetaRefreshFragment,
  handleMetaRefreshFragmentJapanese,
  handleHandleFacade,
  handleOpenParent,
  handleSvgLink,
  handleNoopenerLink,
  handleOpenerProbe,
  handleNestedClose,
  handleNestedCloseInner,
  handleSpaPush3,
  handleKeywordUrls,
  handleWorkerProbe,
  handleWorkerProbeScript,
  handleWorkerProbeSharedScript,
  handleRefreshHeader,
  handleRefreshHeaderFrame,
  handleDynamicMeta,
  handleDynamicMetaInner,
  handleSandboxFrame,
  handleSandboxInner,
  handleSrcdocSandbox,
  handleRedirectSpecial,
  handleClickForms,
  handleHeavyProbe,
  handleSpaLoadPush,
  handleModuleWorkerScript,
  handleProbeModule,
  handleSharedCounterScript,
  handleModuleImportPage,
  handleImportmapProbe,
  handleImportmapScopedMain,
  handleMsgFrame,
  handleIsoChild,
  handleIsoEmbed,
  handleXmlSvgDoc,
  handleXmlXhtmlDoc,
  handleXmlXsltDoc,
  handleProbeXsl,
  handleXmlXsltMalformed,
  handleXmlDocFrame,
  handleLinkImagesrcset,
  handleProbeFont,
  handleFontWorkerScript,
  handleThrowWorkerScript,
  handleSandboxFontFrame,
  handleImportmapIntegrityProbe,
  handleIntegrityPolicyPage,
  handleIntegrityPolicyScript,
  handleReferrerMetaPage,
  handleReferrerHeaderPage,
  handleMetaCspPage,
  handleDataFramePage,
  handleDataFramesetPage,
  handlePaintWorkletImport,
  handleAudioWorkletImport,
  handleModuleWorkerCross,
  handleChildLocationPage,
  handlePaintWorkletRel,
  handleNestedImportModule,
} from './routes/behaviour.mjs';

// No arguments are defined (the harness spawns this file with
// none, PORT in the environment); one passed anyway is a usage
// error, not silently ignored while a server starts. The
// usage error counts the arguments without echoing them, as
// the production entry points do: an argument can carry a
// credential.
const args = process.argv.slice(2);
if (args.length > 0) {
  console.error(`usage: node test/fixtures/target-site/server.mjs (got ${args.length} argument(s))`);
  process.exit(2);
}

// PORT is operator input (the harness pins a free port through
// it): decimal digits naming a real port, or unset for the
// default. Anything else is a usage error here, not a listen()
// throw naming a NaN or an out-of-range port. The value is
// not echoed, for the same reason as the arguments above.
const rawPort = process.env.PORT;
if (rawPort !== undefined && rawPort !== '' && (!/^\d+$/.test(rawPort) || Number(rawPort) > 65535)) {
  console.error('usage: PORT must be a port number 0-65535');
  process.exit(2);
}
const PORT = rawPort ? Number(rawPort) : 9100;

// The fixture's own base as the request reached it: a route
// naming itself absolutely names the listener it was asked
// on, http or https, not always the plain one.
const selfBase = (req) =>
  `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`;

// Set when the TLS listener binds, before the http listener
// starts, so a health answer always carries the real port.
let tlsPort = null;

const ROUTES = [
  { method: 'GET', path: '/', desc: 'Main page with links/buttons/forms exercising every new-tab/new-window path', handler: (req, res) => { if (req.method === 'GET') handleHome(res); else send(res, 404, page('Not found', 'nf')); } },
  { method: 'GET', path: '/p2', desc: 'Simple page with a window.close() link and a back link', handler: (req, res) => send(res, 200, page('Page 2', '<h1>Page 2</h1><a href="#" onclick="window.close();return false">close</a><a id="back" href="/">home</a>')) },
  { method: 'GET', path: '/p3', desc: 'Simple page (named-target destination)', handler: (req, res) => send(res, 200, page('Page 3', '<h1>Page 3</h1>')) },
  { method: 'GET', path: '/inner', desc: 'Simple page loaded into a named in-page <iframe name="inner">', handler: (req, res) => send(res, 200, page('Inner', '<h1>Inner</h1>')) },
  { method: 'GET', path: '/permission-elements', desc: 'Permission elements in served markup, declarative shadow trees included (NEW-T79)', handler: (req, res) => send(res, 200, page('Permission Elements',
    '<h1>Permission Elements</h1>' +
    '<camera id="pe-served-camera"></camera>' +
    '<microphone id="pe-served-microphone"></microphone>' +
    '<usermedia id="pe-served-usermedia"></usermedia>' +
    '<geolocation id="pe-served-geo" autolocate></geolocation>' +
    '<div id="pe-open-host"><template shadowrootmode="open">' +
    '<geolocation id="pe-open-geo" autolocate></geolocation>' +
    '<camera id="pe-open-camera"></camera></template></div>' +
    '<div id="pe-closed-host"><template shadowrootmode="closed">' +
    '<geolocation id="pe-closed-geo" autolocate></geolocation>' +
    '<camera id="pe-closed-camera"></camera></template></div>')) },
  { method: 'GET', path: '/closed-shadow-links', desc: 'Links, forms and an area in declarative closed shadow trees, open and script-made controls beside them (NEW-T80)', handler: (req, res) => send(res, 200, page('Closed Shadow Links',
    '<h1>Closed Shadow Links</h1>' +
    '<a id="cs-doc-link" href="/p2">document link</a>' +
    '<div id="cs-blank-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<a class="ctl" href="/p3" target="_blank">blank</a></template></div>' +
    '<div id="cs-top-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<a class="ctl" href="/p3" target="_top">top</a></template></div>' +
    '<div id="cs-plain-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<a class="ctl" href="/p2">plain</a></template></div>' +
    '<div id="cs-download-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<a class="ctl" href="/p3" download="cs.txt">download</a></template></div>' +
    '<div id="cs-external-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<a class="ctl" href="yoroxytest://open">external</a></template></div>' +
    '<div id="cs-data-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<a class="ctl" href="data:text/html,&lt;h1&gt;data&lt;/h1&gt;">data</a></template></div>' +
    '<div id="cs-area-host" class="host"><template shadowrootmode="closed">' +
    '<img src="/icon.png" usemap="#cs-map" width="300" height="44" alt="area">' +
    '<map name="cs-map"><area href="/p3" target="_blank" shape="rect" coords="0,0,300,44" alt="area"></map>' +
    '</template></div>' +
    '<div id="cs-form-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<form method="post" action="/post" target="_blank">' +
    '<input type="hidden" name="a" value="1"><button class="ctl" type="submit">form blank</button></form></template></div>' +
    '<div id="cs-formtarget-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<form method="post" action="/post">' +
    '<input type="hidden" name="a" value="1"><button class="ctl" type="submit" formtarget="_blank">formtarget blank</button></form></template></div>' +
    '<div id="cs-form-external-host" class="host"><template shadowrootmode="closed">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<form action="yoroxytest://open">' +
    '<button class="ctl" type="submit">form external</button></form></template></div>' +
    '<div id="cs-open-host" class="host"><template shadowrootmode="open">' +
    '<style>.ctl{display:block;width:300px;height:44px}</style>' +
    '<a class="ctl" href="/p3" target="_blank">open blank</a></template></div>' +
    '<div id="cs-made-host" class="host"></div>',
    '<base target="_blank">' +
    '<style>.host{display:block;width:300px;height:44px}' +
    '.ctl{display:block;width:300px;height:44px}</style>')) },
  { method: 'GET', path: '/sandbox-tokens-frame', desc: 'Sandboxed frames with and without the modal, pointer-lock, orientation-lock and storage-access tokens (NEW-T80)', handler: (req, res) => send(res, 200, page('Sandbox Tokens Frame',
    '<h1>Sandbox Tokens Frame</h1>' +
    '<iframe id="tokens-none" sandbox="allow-scripts allow-same-origin" ' +
    'src="/sandbox-tokens-inner" style="width:400px;height:300px"></iframe>' +
    '<iframe id="tokens-all" sandbox="allow-scripts allow-same-origin allow-modals ' +
    'allow-pointer-lock allow-orientation-lock allow-storage-access-by-user-activation" ' +
    'src="/sandbox-tokens-inner" style="width:400px;height:300px"></iframe>')) },
  { method: 'GET', path: '/sandbox-tokens-inner', desc: 'Probe of showModal, pointer lock, orientation lock, storage access and print under sandbox tokens (NEW-T80)', handler: (req, res) => send(res, 200, page('Sandbox Tokens Inner',
    '<h1>Sandbox Tokens Inner</h1>' +
    '<dialog id="dlg">hi</dialog><div id="pl-target">pointer</div>' +
    '<button id="probe">probe</button>' +
    '<script>' +
    'document.getElementById("probe").addEventListener("click", async function () {' +
    '  var settle = function (p) { return Promise.race([' +
    '    Promise.resolve(p).then(function (v) {' +
    '        return v === undefined ? "resolved" : "resolved: " + v; },' +
    '      function (e) { return e.name + ": " + e.message; }),' +
    '    new Promise(function (r) { setTimeout(function () { r("pending"); }, 4000); })]); };' +
    '  var out = { pointerLockErrors: 0, printEvents: [] };' +
    '  document.addEventListener("pointerlockerror", function () {' +
    '    out.pointerLockErrors++; });' +
    '  var pl = document.getElementById("pl-target").requestPointerLock();' +
    '  out.pointerLock = await settle(pl);' +
    '  try { document.exitPointerLock(); } catch (e) {}' +
    '  out.orientationInvalid = await settle(screen.orientation.lock("bogus"));' +
    '  out.orientation = await settle(screen.orientation.lock("portrait"));' +
    '  try { screen.orientation.unlock(); } catch (e) {}' +
    '  out.hasStorageAccess = await settle(document.hasStorageAccess()' +
    '    .then(function (v) { return String(v); }));' +
    '  out.requestStorageAccess = await settle(document.requestStorageAccess());' +
    '  var dlg = document.getElementById("dlg");' +
    '  try { dlg.showModal(); out.showModal = String(dlg.open); dlg.close(); }' +
    '  catch (e) { out.showModal = e.name + ": " + e.message; }' +
    '  window.addEventListener("beforeprint", function () {' +
    '    out.printEvents.push("before"); });' +
    '  window.addEventListener("afterprint", function () {' +
    '    out.printEvents.push("after"); });' +
    '  window.print();' +
    '  await new Promise(function (r) { setTimeout(r, 400); });' +
    '  window.__probeResult = out;' +
    '});' +
    '</script>')) },
  { method: 'GET', path: '/search?q=', desc: 'Echoes the q= query param, for verifying search-engine substitution', handler: (req, res, url) => {
      const q = url.searchParams.get('q') || '';
      send(res, 200, page('Search ' + escapeHtml(q), '<h1>Search</h1><p id="q">' + escapeHtml(q) + '</p>'));
    } },
  { method: 'POST', path: '/post', desc: 'Echoes the request method + raw body, for verifying real POST delivery', handler: (req, res) => {
      // Bytes first, decoded once: a multi-byte UTF-8 character
      // split across chunks would garble chunk by chunk.
      // The echo exists for form posts a spec makes (a few
      // bytes); 1 MiB is far past any of them and bounds what a
      // stray or hostile body can make the fixture hold. Past
      // it the request is refused and cut, not buffered whole.
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        if (res.writableEnded) return;
        size += c.length;
        if (size > 1024 * 1024) {
          send(res, 413, page('Too large', '<h1>Too large</h1>'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (res.writableEnded) return;
        const body = Buffer.concat(chunks).toString('utf8');
        send(res, 200, page('Post result', `<h1>Post</h1><p id="body">${escapeHtml(body)}</p><p id="method">${escapeHtml(req.method)}</p>`));
      });
    } },
  { method: 'GET', path: '/form-action', desc: 'POST form to /p3 whose submitter overrides the destination with formaction=/post (and a GET form with formmethod=post)', handler: (req, res) => send(res, 200, page('Form action',
      '<form id="fa" action="/p3" method="post" target="_blank"><input name="a" value="1">' +
      '<button id="fa-btn" type="submit" formaction="/post">send</button></form>' +
      '<form id="fm" action="/p3" method="get" target="_blank"><input name="b" value="2">' +
      '<button id="fm-btn" type="submit" formaction="/post" formmethod="post">send</button></form>')) },
  { method: 'GET', path: '/icon.png', desc: 'A real 1x1 PNG, used as a <link rel=icon> target', handler: (req, res) => send(res, 200, RED_PNG, { 'content-type': 'image/png' }) },
  { method: 'GET', path: '/icon-blue.png', desc: 'A real 1x1 blue PNG, told apart from the red icon by a spec', handler: (req, res) => send(res, 200, BLUE_PNG, { 'content-type': 'image/png' }) },
  { method: 'GET', path: '/icon-green.png', desc: 'A real 1x1 green PNG, told apart from the red and blue icons by a spec', handler: (req, res) => send(res, 200, GREEN_PNG, { 'content-type': 'image/png' }) },
  { method: 'GET', path: '/favicon.ico', desc: 'Same PNG, served at the default favicon path', handler: (req, res) => send(res, 200, RED_PNG, { 'content-type': 'image/png' }) },
  { method: 'GET', path: '/no-content', desc: '204 No Content, for verifying a no-content navigation settles its tab (NEW-T123)', handler: (req, res) => send(res, 204, '') },
  { method: 'GET', path: '/reset-content', desc: '205 Reset Content, the same settle as 204 (NEW-T123)', handler: (req, res) => send(res, 205, '') },
  { method: 'GET', path: '/file.txt', desc: 'Content-Disposition: attachment, for verifying downloads bypass tab handling', handler: (req, res) => send(res, 200, 'hi', { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename=file.txt' }) },
  { method: 'GET', path: '/spa', desc: 'Page with a button that calls history.pushState + sets document.title', handler: (req, res) => send(res, 200, page('SPA', "<h1>SPA</h1><button id=\"push\" onclick=\"history.pushState({}, '', '/spa/route2'); document.title='SPA route2'\">push</button>")) },
  { method: 'GET', path: '/slow', desc: 'Delays the response by ?ms= (default 3000) before responding', handler: (req, res, url) => handleSlow(res, url.searchParams) },
  { method: 'GET', path: '/xss-title', desc: 'Sets document.title to a literal HTML-tag-shaped string via script', handler: (req, res) => handleXssTitle(res) },
  { method: 'GET', path: '/xss-favicon', desc: 'Page + link whose visible attributes contain HTML-tag-shaped text', handler: (req, res) => handleXssFavicon(res) },
  { method: 'GET', path: '/large-favicon.bin', desc: 'Content-Type: text/html served at an icon URL (non-image payload)', handler: (req, res) => send(res, 200, '<html>not an image</html>', { 'content-type': 'text/html' }) },
  { method: 'GET', path: '/top-probe', desc: 'Inline <script> that probes window.top from a real (Scramjet-rewritten) page script', handler: (req, res) => handleTopProbe(res) },
  { method: 'GET', path: '/reach-probe', desc: 'Inline <script> that tries 24 ways to reach the shell document, every eval route, and the Function-family constructors (SEC-T1)', handler: (req, res) => handleReachProbe(res) },
  { method: 'GET', path: '/csp-probe', desc: 'Script that tries the descriptor route to the shell and to run code in the window it reaches (SEC-T2)', handler: (req, res) => handleCspProbe(res) },
  { method: 'GET', path: '/exposure-probe', desc: 'Reads what shell surface a page can name through the descriptor route (SEC-T3)', handler: (req, res) => handleExposureProbe(res) },
  { method: 'GET', path: '/msg-probe', desc: 'Posts forged internal-page messages to the shell from a proxied page (SEC-T11)', handler: (req, res) => handleMsgProbe(res, selfBase(req)) },
  { method: 'GET', path: '/favicon-page?bytes=N&mode=length|chunked', desc: 'Page whose icon is /icon-sized with the same parameters (SEC-T8)', handler: (req, res, url) => handleFaviconPage(res, url.searchParams) },
  { method: 'GET', path: '/favicon-headers-page', desc: 'Page whose icon is the header echo, setting a Strict cookie (NEW-T84)', handler: (req, res) => handleFaviconHeadersPage(res) },
  { method: 'GET', path: '/icon-sized?bytes=N&mode=length|chunked', desc: 'N bytes of a valid image/png (padded), with a Content-Length or chunked without one', handler: (req, res, url) => handleIconSized(res, url.searchParams) },
  { method: 'GET', path: '/title-page?bytes=N', desc: 'Page whose document.title is N characters long (TAB-T2)', handler: (req, res, url) => handleTitlePage(res, url.searchParams) },
  { method: 'GET', path: '/ui-attack', desc: 'Forges interface <-> container messages from a proxied page (SEC-T10)', handler: (req, res) => handleUiAttack(res, selfBase(req)) },
  { method: 'GET', path: '/tall', desc: 'A 5000px tall page, to check that the wheel scrolls it (scrolling)', handler: (req, res) => send(res, 200, page('Tall', '<div style="height:5000px">tall</div>')) },
  { method: 'GET', path: '/spa-multi', desc: 'Buttons #one / #two pushState /spa-multi/one|two; #back calls history.back() (history)', handler: (req, res) => send(res, 200, page('SPA multi', '<button id="one" onclick="history.pushState({}, \'\', \'/spa-multi/one\')">one</button><button id="two" onclick="history.pushState({}, \'\', \'/spa-multi/two\')">two</button><button id="back" onclick="history.back()">back</button><p id="marker">kept</p>')) },
  { method: 'GET', path: '/js-redirect', desc: 'location.replace(\'/p3\') as soon as it runs (history: a redirect is not an entry)', handler: (req, res) => send(res, 200, page('JS redirect', '<p>redirecting</p><script>location.replace(\'/p3\')</script>')) },
  { method: 'GET', path: '/meta-refresh', desc: '<meta http-equiv=refresh content="0;url=/p3"> (history: a redirect is not an entry)', handler: (req, res) => send(res, 200, page('Meta refresh', '<p>redirecting</p>', '<meta http-equiv="refresh" content="0;url=/p3">')) },
  { method: 'GET', path: '/back-button', desc: 'A button #back that calls history.back() (history: a site\'s own Back button)', handler: (req, res) => send(res, 200, page('Back button', '<button id="back" onclick="history.back()">back</button><button id="go2" onclick="history.go(-2)">go-2</button>')) },
  { method: 'GET', path: '/open-handle', desc: 'Buttons that use the window.open() handle: w.location.href = ..., w.location = ..., reading w.location.href', handler: (req, res) => send(res, 200, page('Open handle', '<button id="b1" onclick="var w=window.open(\'\');w.location.href=\'/p3\'">1</button><button id="b2" onclick="var w=window.open(\'/p2\');w.location=\'/p3\'">2</button><button id="b3" onclick="var w=window.open(\'/p2\');document.title=\'href \'+w.location.href">3</button>')) },
  { method: 'GET', path: '/meta-refresh-delayed', desc: '<meta http-equiv=refresh content="2;url=/p3"> (history: a delayed refresh replaces its entry)', handler: (req, res) => handleMetaRefreshDelayed(res) },
  { method: 'GET', path: '/fragment-links', desc: 'Links to /fragment-target#section, same tab (#frag-other) and target=_blank (#frag-blank)', handler: (req, res) => handleFragmentLinks(res) },
  { method: 'GET', path: '/fragment-target', desc: 'Tall page with <h2 id="section"> below the fold, the fragment links\' destination', handler: (req, res) => handleFragmentTarget(res) },
  { method: 'GET', path: '/fragment-anchors', desc: 'Same-page and cross-page anchors to ids with a space, non-ASCII, and a leading ~; buttons set location.hash to the same', handler: (req, res) => handleFragmentAnchors(res) },
  { method: 'GET', path: '/fragment-anchor-target', desc: 'Tall page with space, non-ASCII, and leading-~ anchor ids below the fold', handler: (req, res) => handleFragmentAnchorTarget(res) },
  { method: 'GET', path: '/meta-refresh-fragment', desc: '<meta http-equiv=refresh content="0;url=/fragment-anchor-target?q=1#~AA">', handler: (req, res) => handleMetaRefreshFragment(res) },
  { method: 'GET', path: '/meta-refresh-fragment-japanese', desc: 'Meta refresh to /fragment-anchor-target with a non-ASCII fragment', handler: (req, res) => handleMetaRefreshFragmentJapanese(res) },
  { method: 'GET', path: '/handle-facade', desc: 'Button that opens /p2 and reports the window.open() handle\'s top/parent/self and location.assign realm', handler: (req, res) => handleHandleFacade(res) },
  { method: 'GET', path: '/open-parent', desc: 'Button that calls window.open(\'/p3\', \'_parent\') from the top-level page', handler: (req, res) => handleOpenParent(res) },
  { method: 'GET', path: '/svg-link', desc: 'An SVG <a href="/p2" target="_blank"> link', handler: (req, res) => handleSvgLink(res) },
  { method: 'GET', path: '/noopener-link', desc: 'A rel=noopener target=_blank link to /opener-probe', handler: (req, res) => handleNoopenerLink(res) },
  { method: 'GET', path: '/opener-probe', desc: 'Reports what window.opener is on this page (title + window.__openerProbe)', handler: (req, res) => handleOpenerProbe(res) },
  { method: 'GET', path: '/nested-close', desc: 'Page with a nested iframe (/nested-close-inner) and a target=_blank link to itself', handler: (req, res) => handleNestedClose(res) },
  { method: 'GET', path: '/nested-close-inner', desc: 'Nested page whose button calls window.close()', handler: (req, res) => handleNestedCloseInner(res) },
  { method: 'GET', path: '/spa-push3', desc: 'Button #push3 calls history.pushState three times in a row (/spa-push3/1, /2, /3)', handler: (req, res) => handleSpaPush3(res) },
  { method: 'GET', path: '/find', desc: 'Find-in-page fixture: matches, hidden text, shadow trees, a nested frame, a dynamic match button', handler: (req, res) => handleFind(res) },
  { method: 'GET', path: '/find-inner', desc: 'Nested frame of the find fixture, with a match of its own', handler: (req, res) => handleFindInner(res) },
  { method: 'GET', path: '/keyword-urls', desc: 'Absolute keyword-carrying destinations in every loading/navigation attribute form (NEW-T13)', handler: (req, res) => handleKeywordUrls(res, selfBase(req)) },
  { method: 'GET', path: '/boom.js', desc: 'Script defining a throwing function for stack traces', handler: (req, res) => send(res, 200, 'window.__boom = function () { throw new Error("keepme"); };', { 'content-type': 'text/javascript' }) },
  { method: 'GET', path: '/probe-script.js', desc: 'Script payload for the keyword-urls page, recording document.currentScript', handler: (req, res) => send(res, 200, 'window.__kwScript = true; window.__kwCurrentScript = { src: document.currentScript && document.currentScript.src, attr: document.currentScript && document.currentScript.getAttribute("src") };', { 'content-type': 'text/javascript' }) },
  { method: 'GET', path: '/probe.css', desc: 'Stylesheet payload for the keyword-urls page', handler: (req, res) => send(res, 200, 'h1 { color: inherit; }', { 'content-type': 'text/css' }) },
  { method: 'GET', path: '/paint-worklet.js', desc: 'Paint worklet module registering a painter (NEW-T20)', handler: (req, res) => send(res, 200, 'registerPaint("yoroxy-test", class { paint() {} });', { 'content-type': 'text/javascript' }) },
  { method: 'GET', path: '/probe-media.mp4', desc: 'Media payload (not a real MP4) for the keyword-urls page', handler: (req, res) => send(res, 200, 'not-a-real-mp4', { 'content-type': 'video/mp4' }) },
  { method: 'GET', path: '/probe-audio.mp3', desc: 'Audio payload (not a real MP3) for the keyword-urls page', handler: (req, res) => send(res, 200, 'not-a-real-mp3', { 'content-type': 'audio/mpeg' }) },
  { method: 'GET', path: '/probe-captions.vtt', desc: 'Captions payload for the keyword-urls page', handler: (req, res) => send(res, 200, 'WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n', { 'content-type': 'text/vtt' }) },
  { method: 'POST', path: '/ping-target', desc: 'a[ping] destination for the keyword-urls page', handler: (req, res) => { req.resume(); req.on('end', () => send(res, 204, '')); } },
  { method: 'GET', path: '/keyword-redirect', desc: '302 to a keyword-carrying absolute URL, for the keyword-urls redirect frame (NEW-T13)', handler: (req, res) => send(res, 302, '', { location: `${selfBase(req)}/p2?blockedkeyword=youtube-redirect` }) },
  { method: 'GET', path: '/redirect-unreachable', desc: '302 to an unreachable address (SAVED-T1 session restore)', handler: (req, res) => send(res, 302, '', { location: 'http://127.0.0.1:9/' }) },
  { method: 'GET', path: '/worker-probe', desc: 'Page that starts a dedicated worker fetching /file.txt by relative address (NEW-T20)', handler: (req, res) => handleWorkerProbe(res) },
  { method: 'GET', path: '/worker-probe.js', desc: 'Worker script for the worker-probe page', handler: (req, res) => handleWorkerProbeScript(res) },
  { method: 'GET', path: '/spa-load-push', desc: 'pushState during load, held back by a slow image; records popstate states', handler: (req, res, url) => handleSpaLoadPush(res, url.searchParams) },
  { method: 'GET', path: '/module-worker.js', desc: 'Module worker script statically importing /probe-module.js', handler: (req, res) => handleModuleWorkerScript(res) },
  { method: 'GET', path: '/probe-module.js', desc: 'Module imported by /module-worker.js', handler: (req, res) => handleProbeModule(res) },
  { method: 'GET', path: '/shared-counter.js', desc: 'Shared worker script counting its connections', handler: (req, res) => handleSharedCounterScript(res) },
  { method: 'GET', path: '/module-import-page', desc: 'Inline module script statically importing /probe-module.js', handler: (req, res) => handleModuleImportPage(res) },
  { method: 'GET', path: '/worker-probe-shared.js', desc: 'Shared worker script for the worker-probe page', handler: (req, res) => handleWorkerProbeSharedScript(res) },
  { method: 'GET', path: '/refresh-header?kind=', desc: 'Refresh response header naming an absolute, relative or non-http(s) destination (NEW-T21)', handler: (req, res, url) => handleRefreshHeader(res, selfBase(req), url.searchParams.get('kind')) },
  { method: 'GET', path: '/refresh-header-frame', desc: 'The Refresh-header page in a nested frame (NEW-T21)', handler: (req, res) => handleRefreshHeaderFrame(res) },
  { method: 'GET', path: '/dynamic-meta', desc: 'A script inserts a meta refresh deep in the body, and a nested frame does the same (NEW-T21)', handler: (req, res) => handleDynamicMeta(res) },
  { method: 'GET', path: '/dynamic-meta-inner', desc: 'Nested page whose script inserts a meta refresh deep in the body (NEW-T21)', handler: (req, res) => handleDynamicMetaInner(res) },
  { method: 'GET', path: '/sandbox-frame', desc: 'An iframe sandboxed to allow-scripts only (NEW-T22)', handler: (req, res) => handleSandboxFrame(res) },
  { method: 'GET', path: '/sandbox-inner', desc: 'Sandboxed page offering top/blank/self/download links, window.open, alert and a form (NEW-T22)', handler: (req, res) => handleSandboxInner(res) },
  { method: 'GET', path: '/srcdoc-sandbox', desc: 'Sandboxed srcdoc frames per token set offering pop-up, named, top, parent and form targets (NEW-T22)', handler: (req, res) => handleSrcdocSandbox(res) },
  { method: 'GET', path: '/redirect-special?kind=', desc: '302 to a non-http(s) scheme: file, data, about, javascript or chrome (NEW-T21)', handler: (req, res, url) => handleRedirectSpecial(res, url.searchParams.get('kind')) },
  { method: 'GET', path: '/click-forms', desc: 'Detached _blank click, javascript: _blank link, window.open feature forms, POST and external-scheme forms (NEW-T22)', handler: (req, res) => handleClickForms(res) },
  { method: 'GET', path: '/media-probe', desc: 'Real WAV/WebM/MP4 elements, open-shadow audio, artwork and nested-frame helpers (NEW-T24)', handler: (req, res) => handleMediaProbe(res) },
  { method: 'GET', path: '/media-inner', desc: 'Nested-frame page reporting fullscreen/EME/clipboard/playback delegation (NEW-T24)', handler: (req, res) => handleMediaInner(res) },
  { method: 'GET', path: '/media.wav', desc: 'A real two-second 440 Hz WAV (NEW-T24)', handler: (req, res) => handleMediaFile(res, 'wav') },
  { method: 'GET', path: '/media.webm', desc: 'A real two-second WebM with an Opus tone (NEW-T24)', handler: (req, res) => handleMediaFile(res, 'webm') },
  { method: 'GET', path: '/media.mp4', desc: 'A real two-second MP4 with an AAC tone (NEW-T24)', handler: (req, res) => handleMediaFile(res, 'mp4') },
  { method: 'GET', path: '/heavy-probe', desc: 'Heavy SPA in miniature: 20 pushState / hash steps, location fields, dynamic favicon, bulk DOM (history, favicon)', handler: (req, res) => handleHeavyProbe(res) },
  { method: 'GET', path: '/compat', desc: 'Compatibility probe page (NEW-T27)', handler: (req, res) => handleCompatPage(res) },
  { method: 'GET', path: '/compat-set-cookies?label=', desc: 'Sets Lax/Strict/None/HttpOnly/Secure cookies valued with the label (NEW-T28)', handler: (req, res, url) => handleCompatSetCookies(req, res, url) },
  { method: 'GET', path: '/compat-headers', desc: 'Echoes the request headers as JSON (NEW-T27)', handler: (req, res, url) => handleCompatHeaders(req, res, url) },
  { method: 'GET', path: '/compat-state', desc: 'What the compatibility endpoints received, as JSON (NEW-T27)', handler: (req, res) => handleCompatState(res) },
  { method: 'GET', path: '/compat-reset', desc: 'Clears the compatibility state (NEW-T27)', handler: (req, res) => handleCompatReset(res) },
  { method: 'GET', path: '/compat-sse', desc: 'Server-sent events: first stream ends, reconnect is recorded (NEW-T29)', handler: (req, res) => handleCompatSse(req, res) },
  { method: 'GET', path: '/compat-hold', desc: 'Page holding a WebSocket, worker WebSockets, a frame WebSocket, an EventSource and a fetch stream open, counted at the origin', handler: (req, res) => handleCompatHoldPage(res) },
  { method: 'GET', path: '/compat-hold-frame', desc: 'Nested frame of the hold page, holding one WebSocket open', handler: (req, res) => handleCompatHoldFrame(res) },
  { method: 'GET', path: '/compat-hold-worker.js', desc: 'Dedicated or shared worker holding one WebSocket open', handler: (req, res) => handleCompatHoldWorkerScript(req, res) },
  { method: 'GET', path: '/compat-sse-hold', desc: 'EventSource stream standing until the client goes away, counted at the origin', handler: (req, res) => handleCompatSseHold(req, res) },
  { method: 'GET', path: '/compat-stream-hold', desc: 'Fetch stream standing until the client goes away, counted at the origin', handler: (req, res) => handleCompatStreamHold(req, res) },
  { method: 'POST', path: '/compat-upload', desc: 'Upload sink answering the byte count (NEW-T31)', handler: (req, res) => handleCompatUpload(req, res) },
  { method: 'GET', path: '/compat-unicode', desc: 'Unicode download links and accept-charset forms (NEW-T33)', handler: (req, res) => handleCompatUnicodePage(res) },
  { method: 'GET', path: '/%E6%97%A5%E6%9C%AC%E8%AA%9E.txt', desc: 'Attachment with no filename on a Unicode path (NEW-T33)', handler: (req, res) => handleCompatUnicodeFile(res) },
  { method: 'GET', path: '/compat-sjis-name', desc: 'Attachment with raw Shift_JIS bytes in filename (NEW-T33)', handler: (req, res) => handleCompatSjisName(res) },
  { method: 'GET', path: '/compat-star-name', desc: 'Attachment with filename* UTF-8 (NEW-T33)', handler: (req, res) => handleCompatStarName(res) },
  { method: 'GET', path: '/compat-sjis-nocharset', desc: 'Shift_JIS page with no charset declaration (NEW-T33)', handler: (req, res) => handleCompatSjisPage(res, 'none') },
  { method: 'GET', path: '/compat-sjis-meta', desc: 'Shift_JIS page with a meta charset (NEW-T33)', handler: (req, res) => handleCompatSjisPage(res, 'meta') },
  { method: 'GET', path: '/compat-sjis-header', desc: 'Shift_JIS page with a header charset (NEW-T33)', handler: (req, res) => handleCompatSjisPage(res, 'header') },
  { method: 'GET', path: '/compat-echo', desc: 'Records the submitted bytes, GET or POST, as they arrived (NEW-T33)', handler: (req, res) => handleCompatEcho(req, res) },
  { method: 'GET', path: '/compat-redirect?to=', desc: '302 to the named address (NEW-T44)', handler: (req, res, url) => handleCompatRedirect(req, res, url) },
  { method: 'GET', path: '/compat-worker.js', desc: 'Worker fetching a named address and reporting the headers seen', handler: (req, res) => handleCompatWorkerScript(req, res) },
  { method: 'GET', path: '/compat-imported.js', desc: 'Script a dedicated worker importScripts, load recorded', handler: (req, res) => handleCompatImportedScript(req, res) },
  { method: 'GET', path: '/compat-module-worker.js', desc: 'Module worker importing a module then fetching, loads recorded', handler: (req, res) => handleCompatModuleWorkerScript(req, res) },
  { method: 'GET', path: '/compat-imported-module.js', desc: 'Module a module worker imports, load recorded', handler: (req, res) => handleCompatImportedModule(req, res) },
  { method: 'GET', path: '/compat-shared-worker.js', desc: 'Shared worker fetching on connect, load recorded', handler: (req, res) => handleCompatSharedWorkerScript(req, res) },
  { method: 'GET', path: '/compat-set-none-cookies', desc: 'Sets SameSite=None cookies with and without Secure', handler: (req, res) => handleCompatSetNoneCookies(res) },
  { method: 'GET', path: '/compat-opener', desc: 'Opens a popup and records its messages with source identity', handler: (req, res) => handleCompatOpenerPage(res) },
  { method: 'GET', path: '/compat-popup', desc: 'Popup recording opener messages with source identity', handler: (req, res) => handleCompatPopupPage(res) },
  { method: 'GET', path: '/importmap-probe', desc: 'Import map exact/prefix/null/scope entries for dynamic import and import.meta.resolve (NEW-T44)', handler: (req, res) => handleImportmapProbe(res) },
  { method: 'GET', path: '/im-scoped/main.js', desc: 'Module under the import-map scope (NEW-T44)', handler: (req, res) => handleImportmapScopedMain(res) },
  { method: 'GET', path: '/im-lib/probe-module.js', desc: 'Module the import-map prefix entry names (NEW-T44)', handler: (req, res) => handleProbeModule(res) },
  { method: 'GET', path: '/im-scoped-lib/probe-module.js', desc: 'Module the scoped prefix entry names (NEW-T44)', handler: (req, res) => handleProbeModule(res) },
  { method: 'GET', path: '/msg-frame', desc: 'Records postMessage deliveries with origin and source identity (NEW-T44)', handler: (req, res) => handleMsgFrame(res) },
  { method: 'GET', path: '/iso-embed', desc: 'Frame-isolation embedder with same/cross/sandboxed children (SEC-T1)', handler: (req, res) => handleIsoEmbed(res) },
  { method: 'GET', path: '/iso-child', desc: 'Frame-isolation child probing parent/top reach (SEC-T1)', handler: (req, res) => handleIsoChild(res) },
  { method: 'GET', path: '/xml-svg-doc', desc: 'An SVG document naming absolute destinations in a stylesheet instruction, style @import, image href/xlink:href, script href, an inline CDATA fetch and a link (NEW-T61)', handler: (req, res) => handleXmlSvgDoc(res, selfBase(req)) },
  { method: 'GET', path: '/xml-xhtml-doc', desc: 'An XHTML document naming absolute destinations in a stylesheet link, script, image, an inline CDATA fetch and a link (NEW-T61)', handler: (req, res) => handleXmlXhtmlDoc(res, selfBase(req)) },
  { method: 'GET', path: '/xml-doc-frame', desc: 'The SVG and XHTML documents in nested frames (NEW-T61)', handler: (req, res) => handleXmlDocFrame(res) },
  { method: 'GET', path: '/xml-xslt-doc', desc: 'An XML document naming XSLT stylesheets in both xml-stylesheet types beside a CSS one (NEW-T69)', handler: (req, res) => handleXmlXsltDoc(res, selfBase(req)) },
  { method: 'GET', path: '/probe.xsl', desc: 'An XSLT stylesheet including another sheet and reading a document by absolute address (NEW-T69)', handler: (req, res) => handleProbeXsl(res, selfBase(req)) },
  { method: 'GET', path: '/xml-xslt-malformed', desc: 'An XSLT stylesheet instruction on malformed XML (NEW-T69)', handler: (req, res) => handleXmlXsltMalformed(res, selfBase(req)) },
  { method: 'GET', path: '/link-imagesrcset', desc: 'A Link header preloading an image through an imagesrcset parameter with absolute candidates, beside a quoted title carrying a comma and semicolon (NEW-T61)', handler: (req, res) => handleLinkImagesrcset(res, selfBase(req)) },
  { method: 'GET', path: '/probe-font.woff2', desc: 'The test font as a site font (NEW-T62)', handler: (req, res) => handleProbeFont(res) },
  { method: 'GET', path: '/font-worker.js', desc: 'Worker loading the test font by relative addresses (NEW-T62)', handler: (req, res) => handleFontWorkerScript(res) },
  { method: 'GET', path: '/throw-worker.js', desc: 'Worker script that throws (NEW-T62)', handler: (req, res) => handleThrowWorkerScript(res) },
  { method: 'GET', path: '/sandbox-font-frame', desc: 'Page starting a blob worker that loads the test font, reporting to its embedder (NEW-T62)', handler: (req, res) => handleSandboxFontFrame(res, selfBase(req)) },
  { method: 'GET', path: '/importmap-integrity-probe', desc: 'Import map with a wrong integrity hash for the module it maps (NEW-T64)', handler: (req, res) => handleImportmapIntegrityProbe(res, selfBase(req)) },
  { method: 'GET', path: '/integrity-policy-page', desc: 'A page under Integrity-Policy blocked-destinations=(script), report-only beside it (NEW-T71)', handler: (req, res) => handleIntegrityPolicyPage(res) },
  { method: 'GET', path: '/integrity-policy-script.js', desc: 'The external script the Integrity-Policy page loads (NEW-T71)', handler: (req, res) => handleIntegrityPolicyScript(res) },
  { method: 'GET', path: '/referrer-meta-page', desc: 'A page whose referrer meta names a plain address with a token, no policy (NEW-T71)', handler: (req, res) => handleReferrerMetaPage(res, selfBase(req)) },
  { method: 'GET', path: '/referrer-header-page?hdr=', desc: 'A page under a named Referrer-Policy header value (NEW-T71)', handler: (req, res, url) => handleReferrerHeaderPage(req, res, url) },
  { method: 'GET', path: '/meta-csp-page', desc: 'A page carrying a meta Content-Security-Policy in its head and another in its body (NEW-T72)', handler: (req, res) => handleMetaCspPage(res) },
  { method: 'GET', path: '/data-frame-page', desc: 'Static data: iframe documents naming cross-origin loads (NEW-T75)', handler: (req, res) => handleDataFramePage(res, selfBase(req)) },
  { method: 'GET', path: '/data-frameset-page', desc: 'A frameset whose frame stands a data: document (NEW-T75)', handler: (req, res) => handleDataFramesetPage(res, selfBase(req)) },
  { method: 'GET', path: '/paint-worklet-import.js', desc: 'Paint worklet module statically importing the other origin (NEW-T77)', handler: (req, res) => handlePaintWorkletImport(res, selfBase(req)) },
  { method: 'GET', path: '/audio-worklet-import.js', desc: 'Audio worklet module statically importing the other origin (NEW-T77)', handler: (req, res) => handleAudioWorkletImport(res, selfBase(req)) },
  { method: 'GET', path: '/child-location-page', desc: 'A page navigating child frames by location to data: documents (NEW-T75)', handler: (req, res) => handleChildLocationPage(res, selfBase(req)) },
  { method: 'GET', path: '/paint-worklet-rel.js', desc: 'Paint worklet module importing relatively (NEW-T77)', handler: (req, res) => handlePaintWorkletRel(res) },
  { method: 'GET', path: '/nested-import-module.js', desc: 'A module importing the other origin (NEW-T77)', handler: (req, res) => handleNestedImportModule(res, selfBase(req)) },
  { method: 'GET', path: '/module-worker-cross.js', desc: 'Module worker script statically importing the other origin (NEW-T78)', handler: (req, res) => handleModuleWorkerCross(res, selfBase(req)) },
  { method: 'GET', path: '/__test/health', desc: 'This route list and the https listener port (tlsPort), as JSON', handler: (req, res) => send(res, 200, JSON.stringify({ routes: ROUTES, tlsPort }, null, 2), { 'content-type': 'application/json' }) },
];

// Dispatch takes the first route whose pathname matches, so a
// second entry for one pathname (a query shape or another
// method does not separate them) would stand in the health
// list unreachable; refused at startup instead.
{
  const seen = new Set();
  for (const route of ROUTES) {
    const pathname = route.path.split('?')[0];
    if (seen.has(pathname)) {
      throw new Error(`duplicate fixture route path: ${pathname}`);
    }
    seen.add(pathname);
  }
}

function handleRequest(req, res) {
  // A request the fixture cannot parse or a handler that throws
  // is a 500 for that request, never the end of the fixture: an
  // invalid Host header makes the URL constructor throw, and a
  // fixture process dying there would fail every later test in
  // the file for a reason none of them caused. A handler that
  // throws after sending has its response ended as it stands.
  try {
    const url = new URL(req.url, `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host || 'localhost'}`);
    const route = ROUTES.find((r) => r.path.split('?')[0] === url.pathname);
    if (route) return route.handler(req, res, url);
    return send(res, 404, page('Not found', 'nf'));
  } catch (err) {
    if (res.headersSent || res.writableEnded) return res.end();
    return send(res, 500, page('Fixture error', '<h1>Fixture error</h1>'));
  }
}

const server = http.createServer(handleRequest);
const tlsServer = https.createServer(
  { cert: FIXTURE_TLS_CERT, key: FIXTURE_TLS_KEY }, handleRequest);

// WebSocket and the page loads share each server, as they do on a
// site serving both: an upgrade this fixture does not speak is
// refused (routes/compat.mjs).
server.on('upgrade', handleCompatUpgrade);
tlsServer.on('upgrade', handleCompatUpgrade);

// A client that rejects the self-signed certificate aborts the
// handshake; that abort is the expected NEW-T117 traffic, not a
// fixture error, so it is not logged as one.
tlsServer.on('tlsClientError', () => {});

// Loopback only: the fixture serves deliberately hostile pages and
// must not be reachable from the network during a test run. The
// TLS listener binds first (an ephemeral port), so by the time
// the http listener answers health the tlsPort it reports is
// the bound one, never a not-yet-known null.
tlsServer.listen(0, '127.0.0.1', () => {
  tlsPort = tlsServer.address().port;
  server.listen(PORT, '127.0.0.1', () =>
    console.log(`target-site fixture listening on ${PORT} (https on ${tlsPort})`));
});
