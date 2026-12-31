/*
 * Pages for proxied-page behaviour coverage: delayed meta refresh, fragment
 * navigation, the window.open() handle facade, window.open targets, SVG and
 * rel=noopener links, nested-frame window.close(), and repeated pushState.
 * Scripts here run as the page's own scripts, through Scramjet's rewriting.
 */
import fs from 'node:fs';
import { page, send } from '../http-helpers.mjs';

export function handleMetaRefreshDelayed(res) {
  send(
    res,
    200,
    page(
      'Meta Refresh Delayed',
      '<h1>Meta Refresh Delayed</h1><p id="marker">still here</p>',
      '<meta http-equiv="refresh" content="2;url=/p3">'
    )
  );
}

export function handleFragmentLinks(res) {
  send(
    res,
    200,
    page(
      'Fragment Links',
      '<h1>Fragment Links</h1>' +
        '<a id="frag-other" href="/fragment-target#section">fragment, same tab</a><br>' +
        '<a id="frag-blank" href="/fragment-target#section" target="_blank">fragment, new tab</a>'
    )
  );
}

export function handleFragmentTarget(res) {
  send(
    res,
    200,
    page(
      'Fragment Target',
      '<h1>Fragment Target</h1><div style="height:1500px"></div><h2 id="section">Section</h2>'
    )
  );
}

/* Anchor targets whose ids need percent-encoding in a fragment (a
 * space, non-ASCII) or start with '~', each far below the fold. */
function anchorTargets() {
  return ['a b', '\u3042\u3044\u3046', '~abc', '~AA']
    .map((id) => `<div style="height:1200px"></div><h2 id="${id}">Target ${id}</h2>`)
    .join('') + '<div style="height:1200px"></div>';
}

export function handleFragmentAnchors(res) {
  send(
    res,
    200,
    page(
      'Fragment Anchors',
      '<h1>Fragment Anchors</h1>' +
        '<a id="link-space" href="#a b">space</a><br>' +
        '<a id="link-japanese" href="#\u3042\u3044\u3046">japanese</a><br>' +
        '<a id="link-tilde" href="#~abc">tilde</a><br>' +
        '<a id="link-cross-japanese" href="/fragment-anchor-target#\u3042\u3044\u3046">cross japanese</a><br>' +
        '<button id="hash-space">hash space</button>' +
        '<button id="hash-japanese">hash japanese</button>' +
        '<button id="hash-tilde-aa">hash tilde aa</button>' +
        '<button id="push-japanese">push japanese</button>' +
        '<button id="push-tilde-aa">push tilde aa</button>' +
        anchorTargets() +
        '<script>' +
        "document.getElementById('hash-space').addEventListener('click', function () { location.hash = 'a b'; });" +
        "document.getElementById('hash-japanese').addEventListener('click', function () { location.hash = '\u3042\u3044\u3046'; });" +
        "document.getElementById('hash-tilde-aa').addEventListener('click', function () { location.hash = '~AA'; });" +
        "document.getElementById('push-japanese').addEventListener('click', function () { history.pushState({}, '', '#\u3042\u3044\u3046'); });" +
        "document.getElementById('push-tilde-aa').addEventListener('click', function () { history.pushState({}, '', '#~AA'); });" +
        '</script>'
    )
  );
}

export function handleFragmentAnchorTarget(res) {
  send(
    res,
    200,
    page('Fragment Anchor Target', '<h1>Fragment Anchor Target</h1>' + anchorTargets())
  );
}

export function handleMetaRefreshFragment(res) {
  send(
    res,
    200,
    page(
      'Meta Refresh Fragment',
      '<p>redirecting</p>',
      '<meta http-equiv="refresh" content="0;url=/fragment-anchor-target?q=1#~AA">'
    )
  );
}

export function handleMetaRefreshFragmentJapanese(res) {
  send(
    res,
    200,
    page(
      'Meta Refresh Fragment Japanese',
      '<p>redirecting</p>',
      '<meta http-equiv="refresh" content="0;url=/fragment-anchor-target#\u3042\u3044\u3046">'
    )
  );
}

/*
 * Opens a tab and reports what the returned handle looks like from inside
 * the page: whether top/parent/self/window are the handle itself, and which
 * realm w.location.assign belongs to. The realm check compares the
 * function's constructor with this page's Function (w.focus, a function the
 * patch creates in the page, is the control) and asks the constructor for
 * its global, reporting whether that global is this page or holds the
 * shell's document (#ui / #address). Nothing is written through it.
 */
export function handleHandleFacade(res) {
  send(
    res,
    200,
    page(
      'Handle Facade',
      `<h1>Handle Facade</h1>
      <button id="open-facade">open</button>
      <pre id="result">pending</pre>
      <script>
        document.getElementById('open-facade').addEventListener('click', function () {
          var w = window.open('/p2', '_blank');
          var out = { returned: w === null ? 'null' : typeof w };
          if (w) {
            out.topIsSelf = w.top === w;
            out.parentIsSelf = w.parent === w;
            out.selfIsSelf = w.self === w;
            out.windowIsSelf = w.window === w;
            out.assignType = typeof w.location.assign;
            try {
              var g = w.location.assign.constructor('return this')();
              out.assignRealmIsPage = g === window;
              out.assignRealmHasShellDocument = !!(
                g && g.document && g.document.getElementById &&
                (g.document.getElementById('ui') || g.document.getElementById('address'))
              );
              out.assignRealmDocumentTitle = g && g.document ? String(g.document.title) : null;
            } catch (e) {
              out.assignRealmThrew = String((e && e.name) || e);
            }
            window.__facade = w;
          }
          window.__facadeProbe = out;
          document.getElementById('result').textContent = JSON.stringify(out);
        });
      </script>`
    )
  );
}

export function handleOpenParent(res) {
  send(
    res,
    200,
    page(
      'Open Parent',
      '<h1>Open Parent</h1>' +
        '<button id="open-parent" onclick="window.open(\'/p3\', \'_parent\')">open _parent</button>'
    )
  );
}

export function handleSvgLink(res) {
  send(
    res,
    200,
    page(
      'SVG Link',
      '<h1>SVG Link</h1>' +
        '<svg width="240" height="80" viewBox="0 0 240 80">' +
        '<a id="svg-blank" href="/p2" target="_blank">' +
        '<rect x="0" y="0" width="240" height="80" fill="#dde"></rect>' +
        '<text x="12" y="46" font-size="20">svg blank link</text>' +
        '</a></svg>'
    )
  );
}

export function handleNoopenerLink(res) {
  send(
    res,
    200,
    page(
      'Noopener Link',
      '<h1>Noopener Link</h1>' +
        '<a id="noopener" href="/opener-probe" target="_blank" rel="noopener">noopener</a>'
    )
  );
}

/* Reports, in its title and on window.__openerProbe, what window.opener is here. */
export function handleOpenerProbe(res) {
  send(
    res,
    200,
    page(
      'Opener Probe (pending)',
      `<h1>Opener Probe</h1><pre id="result">pending</pre>
      <script>
        var out = {
          openerNull: window.opener === null,
          openerType: typeof window.opener,
          canReadOpenerDocument: false
        };
        try {
          out.canReadOpenerDocument = !!(
            window.opener && window.opener.document &&
            typeof window.opener.document.title === 'string'
          );
        } catch (e) {
          out.openerDocumentThrew = true;
        }
        window.__openerProbe = out;
        document.title = out.openerNull ? 'Opener Probe: null' : 'Opener Probe: present';
        document.getElementById('result').textContent = JSON.stringify(out);
      </script>`
    )
  );
}

/*
 * A page with a nested frame whose button calls window.close(). The
 * #self-blank link opens this same page in a link-created tab, so the tab
 * under test is one a script could close from its top document.
 */
export function handleNestedClose(res) {
  send(
    res,
    200,
    page(
      'Nested Close',
      '<h1>Nested Close</h1>' +
        '<a id="self-blank" href="/nested-close" target="_blank">open in new tab</a><br>' +
        '<iframe id="nested" src="/nested-close-inner" style="width:300px;height:100px"></iframe>'
    )
  );
}

export function handleNestedCloseInner(res) {
  send(
    res,
    200,
    page(
      'Nested Close Inner',
      '<h1>Nested Close Inner</h1>' +
        '<button id="close-self" onclick="window.close()">close</button>'
    )
  );
}

/* One click, three pushState calls in a row: /spa-push3/1, /2, /3. */
export function handleSpaPush3(res) {
  send(
    res,
    200,
    page(
      'SPA Push3',
      `<h1>SPA Push3</h1><p id="marker">kept</p>
      <button id="push3">push three</button>
      <script>
        document.getElementById('push3').addEventListener('click', function () {
          for (var i = 1; i <= 3; i++) {
            history.pushState({ n: i }, '', '/spa-push3/' + i);
          }
        });
      </script>`
    )
  );
}

/*
 * A page whose loading and navigation destinations are absolute
 * URLs carrying a blocked keyword in path and query, one per
 * element/attribute form a page can load or navigate through.
 * The destinations point back at this fixture (origin is the
 * request's own), so every load really happens through the
 * proxy and a spec can collect the request URLs the browser
 * actually issued. Forms that only name a destination without
 * loading it (cite, ping before a click, a meta image) are
 * here for their attribute values. What a page writes as text
 * or data-* is not here: that stays readable by design
 * (SECURITY.md), and this page is about destinations.
 */
export function handleKeywordUrls(res, origin) {
  // The value names its element, so a request that escapes the
  // proxy identifies the destination form that issued it.
  const kw = (path, tag) => `${origin}${path}?blockedkeyword=youtube-${tag}`;
  // Raw HTML rather than page(): the manifest attribute belongs on
  // the html element itself.
  send(
    res,
    200,
    '<!doctype html><html manifest="' + kw('/probe.css', 'manifest') + '">' +
    '<head><meta charset="utf-8"><title>Keyword URLs</title>' +
    `<link rel="icon" href="${kw('/icon.png', 'icon')}">` +
    `<link id="kw-css" rel="stylesheet" href="${kw('/probe.css', 'css')}">` +
    `<link id="kw-imagesrcset" rel="preload" as="image" ` +
    `imagesrcset="${kw('/icon.png', 'imagesrcset')}">` +
    `<script id="kw-script" src="${kw('/probe-script.js', 'script')}"></script>` +
    `<meta property="og:image" content="${kw('/icon.png', 'og')}">` +
    '<script type="importmap" id="kw-importmap">' +
    JSON.stringify({
      imports: { 'kw-mod': kw('/probe-script.js', 'importmap') },
      scopes: { [origin + '/']: { 'kw-scoped': kw('/probe-script.js', 'importmap-scope') } },
      integrity: { [kw('/probe-script.js', 'importmap-integrity')]: 'sha384-AAAA' },
    }) +
    '</script>' +
    '<script type="speculationrules" id="kw-speculation">' +
    JSON.stringify({
      prerender: [{ urls: [kw('/p2', 'speculation')] }],
    }) +
    '</script></head><body>' +
      '<h1>Keyword URLs</h1>' +
        `<a id="kw-link" href="${kw('/p2', 'link')}">link</a><br>` +
        `<a id="kw-ping" href="/p2" ping="${kw('/ping-target', 'ping')}">ping</a><br>` +
        `<img id="kw-img" src="${kw('/icon.png', 'img')}" alt="">` +
        `<img id="kw-dynsrc" src="${kw('/icon.png', 'dynsrc-src')}" ` +
        `dynsrc="${kw('/icon.png', 'dynsrc')}" alt="">` +
        `<img id="kw-lowsrc" src="${kw('/icon.png', 'lowsrc-src')}" ` +
        `lowsrc="${kw('/icon.png', 'lowsrc')}" alt="">` +
        `<picture><source id="kw-picture-source" srcset="${kw('/icon.png', 'picture-source')}">` +
        `<img id="kw-picture-img" src="${kw('/icon.png', 'picture-img')}" alt=""></picture>` +
        `<iframe id="kw-frame" src="${kw('/inner', 'frame')}" style="width:200px;height:60px"></iframe>` +
        // An HTTP redirect: the service worker rewrites the
        // Location and stamps its $rfs/$io parameters on the
        // redirected frame URL, which is a destination form of
        // its own (NEW-T13).
        `<iframe id="kw-redirect-frame" src="${kw('/keyword-redirect', 'redirect-frame')}" style="width:200px;height:60px"></iframe>` +
        `<video id="kw-video" preload="metadata" poster="${kw('/icon.png', 'poster')}" ` +
        `src="${kw('/probe-media.mp4', 'video')}">` +
        `<source id="kw-video-source" src="${kw('/probe-media.mp4', 'video-source')}">` +
        `<track id="kw-track" kind="captions" default src="${kw('/probe-captions.vtt', 'track')}">` +
        '</video>' +
        `<audio id="kw-audio" preload="metadata" src="${kw('/probe-audio.mp3', 'audio')}">` +
        `<source id="kw-audio-source" src="${kw('/probe-audio.mp3', 'audio-source')}"></audio>` +
        // The object / embed stand in iframes (the patch); the
        // attributes beside data / src are the ones a carried-over
        // copy must not bring with it - srcdoc naming a document
        // with a real image address in it first - beside the
        // carried id / title / width that must survive.
        `<object id="kw-object" title="kw object" width="120" ` +
        `data="${kw('/inner', 'object')}" ` +
        `srcdoc="&lt;img src=&quot;${kw('/icon.png', 'object-srcdoc')}&quot;&gt;" ` +
        `sandbox="allow-scripts" allow="camera" allowfullscreen ` +
        `csp="default-src 'none'" credentialless nonce="kw-nonce" ` +
        `integrity="sha384-AAAA" onload="window.__kwObjectLoad=1" ` +
        `data-next="${kw('/p2', 'object-data')}"></object>` +
        `<embed id="kw-embed" title="kw embed" width="130" ` +
        `src="${kw('/inner', 'embed')}" ` +
        `srcdoc="&lt;img src=&quot;${kw('/icon.png', 'embed-srcdoc')}&quot;&gt;" ` +
        `sandbox="allow-scripts" allow="camera" allowfullscreen ` +
        `csp="default-src 'none'" credentialless nonce="kw-nonce" ` +
        `integrity="sha384-AAAA" onload="window.__kwEmbedLoad=1" ` +
        `data-next="${kw('/p2', 'embed-data')}">` +
        // An object naming no data stands as an object, so
        // its codebase / archive / classid destinations stand
        // in the DOM to be judged as attributes.
        `<object id="kw-object-attrs" ` +
        `codebase="${kw('/inner', 'object-codebase')}" ` +
        `archive="${kw('/p2', 'object-archive')}" ` +
        `classid="${kw('/p2', 'object-classid')}"></object>` +
        '<form id="kw-form" method="get" action="' + origin + '/search">' +
        '<input name="blockedkeyword" value="youtube">' +
        '<input id="kw-image-input" type="image" src="' + kw('/icon.png', 'image-input') + '" alt="go">' +
        `<button id="kw-button-formaction" type="submit" ` +
        `formaction="${kw('/search', 'button-formaction')}">alt</button>` +
        `<input id="kw-input-formaction" type="submit" ` +
        `formaction="${kw('/search', 'input-formaction')}" value="alt">` +
        '<button id="kw-form-btn" type="submit">search</button></form>' +
        `<table id="kw-table" background="${kw('/icon.png', 'table')}"><tr>` +
        `<td id="kw-td" background="${kw('/icon.png', 'td')}">cell</td></tr></table>` +
        `<blockquote id="kw-blockquote" cite="${kw('/p2', 'blockquote')}">quoted</blockquote>` +
        `<q id="kw-q" cite="${kw('/p2', 'q')}">quoted</q>` +
        `<del id="kw-del" cite="${kw('/p2', 'del')}">deleted</del>` +
        `<ins id="kw-ins" cite="${kw('/p2', 'ins')}">inserted</ins>` +
        `<img id="kw-longdesc" src="${kw('/icon.png', 'longdesc-src')}" longdesc="${kw('/p2', 'longdesc')}" alt="">` +
        `<img id="kw-usemap" src="${kw('/icon.png', 'usemap-src')}" usemap="${kw('/p2', 'usemap')}#kwmap" alt="">` +
        `<map name="kwmap"><area id="kw-area" href="${kw('/p2', 'area')}" alt="area"></map>` +
        '<svg width="120" height="30" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        `<a id="kw-svg-a" xlink:href="${kw('/p2', 'svg-a')}"><text x="0" y="15">svg</text></a>` +
        `<image id="kw-svg-image" xlink:href="${kw('/icon.png', 'svg-image')}" width="10" height="10"></image>` +
        // The same destinations in the non-xlink href form.
        `<a id="kw-svg-a-href" href="${kw('/p2', 'svg-a-href')}"><text x="0" y="15">svg</text></a>` +
        `<image id="kw-svg-image-href" href="${kw('/icon.png', 'svg-image-href')}" width="10" height="10"></image>` +
        `<use id="kw-svg-use" href="${kw('/icon.png', 'svg-use')}"></use>` +
        `<script id="kw-svg-script" href="${kw('/probe-script.js', 'svg-script')}"></script></svg>` +
        // A frame element created by script: in body markup the
        // parser drops it outside a frameset, so this is the form
        // a page can actually put in a document.
        '<script>var f = document.createElement("frame");' +
        'f.id = "kw-frame-el";' +
        `f.setAttribute("src", ${JSON.stringify(kw('/inner', 'frame-el'))});` +
        'document.body.appendChild(f);</script>' +
    '</body></html>'
  );
}

/*
 * A page that starts workers (NEW-T20): a dedicated worker, a
 * blob worker, a module worker and a shared worker. Each script
 * fetches a same-origin file by relative address and reports its
 * own location and what it got, so a spec can judge whether the
 * worker ran encapsulated - its script and its fetch through the
 * proxy - rather than against the app origin.
 */

/*
 * The worker script the probe page's workers run: fetch a
 * same-origin file by relative address, and open a WebSocket to
 * the site's echo endpoint at an address derived from the
 * worker's own location (host and href forms). Both outcomes are
 * reported together, so a worker whose WebSocket throws or never
 * opens says so instead of hanging the page.
 */
function workerProbeScript(post) {
  return (
    'var report = { href: location.href, host: location.host,' +
    '  origin: location.origin };' +
    'var pending = 2;' +
    'function done() { if (--pending === 0) ' + post + '(report); }' +
    'fetch("/file.txt")' +
    '  .then(function (r) { return r.text(); })' +
    '  .then(function (text) { report.text = text; done(); })' +
    '  .catch(function (err) { report.error = String(err); done(); });' +
    'try {' +
    '  report.wsFromHref =' +
    '    new URL("/compat-ws", location.href).href;' +
    '} catch (err) { report.wsFromHref = "throw:" + String(err); }' +
    'try {' +
    '  var ws = new WebSocket(location.host' +
    '    ? (location.protocol === "https:" ? "wss://" : "ws://") +' +
    '      location.host + "/compat-ws"' +
    '    : location.origin.replace(/^http/, "ws") + "/compat-ws");' +
    '  var wsDone = false;' +
    '  var wsFinish = function (value) {' +
    '    if (wsDone) return; wsDone = true;' +
    '    report.ws = value; done();' +
    '  };' +
    '  setTimeout(function () { wsFinish("timeout"); }, 4000);' +
    '  ws.onopen = function () { ws.send("ping"); };' +
    '  ws.onmessage = function (e) {' +
    '    wsFinish("msg:" + e.data); ws.close();' +
    '  };' +
    '  ws.onerror = function () { wsFinish("error"); };' +
    '} catch (err) {' +
    '  report.ws = "throw:" + String(err); done();' +
    '}'
  );
}

export function handleWorkerProbe(res) {
  send(
    res,
    200,
    page(
      'Worker Probe',
      '<h1>Worker Probe</h1>' +
        '<script>' +
        'window.__worker = null;' +
        'window.__workers = {};' +
        'function watch(name, worker, port) {' +
        '  var target = port || worker;' +
        '  target.onmessage = function (e) {' +
        '    window.__workers[name] = e.data;' +
        '    if (name === "dedicated") window.__worker = e.data;' +
        '  };' +
        '  worker.onerror = function (e) {' +
        '    window.__workers[name] =' +
        '      { error: String(e.message || e) };' +
        '    if (name === "dedicated") {' +
        '      window.__worker = window.__workers[name];' +
        '    }' +
        '  };' +
        '}' +
        'watch("dedicated", new Worker("/worker-probe.js"));' +
        'var blobUrl = URL.createObjectURL(new Blob([' +
        JSON.stringify(workerProbeScript('postMessage')) +
        '], { type: "text/javascript" }));' +
        'watch("blob", new Worker(blobUrl));' +
        'watch("module",' +
        '  new Worker("/worker-probe.js", { type: "module" }));' +
        'var shared = new SharedWorker("/worker-probe-shared.js");' +
        'watch("shared", shared, shared.port);' +
        'shared.port.start();' +
        '</script>'
    )
  );
}

export function handleWorkerProbeSharedScript(res) {
  send(
    res,
    200,
    'onconnect = function (e) {' +
      '  var port = e.ports[0]; port.start();' +
      workerProbeScript('port.postMessage') +
      '};',
    { 'content-type': 'text/javascript' }
  );
}

export function handleWorkerProbeScript(res) {
  send(
    res,
    200,
    workerProbeScript('postMessage'),
    { 'content-type': 'text/javascript' }
  );
}

/*
 * A page answered with an HTTP Refresh header (NEW-T21): the
 * destination form the header names - absolute, relative, or a
 * non-http(s) scheme the refresh must not navigate to at all.
 * The absolute form points back at this fixture (origin is the
 * request's own), so a refresh that escapes the proxy lands on
 * the real fixture page in a real browser page, where a spec
 * can see it.
 */
export function handleRefreshHeader(res, origin, kind) {
  const targets = {
    absolute: origin + '/p3',
    relative: '/p3',
    data: 'data:text/html,<h1>Refresh Data</h1>',
    javascript: 'javascript:void(0)',
    file: 'file:///etc/passwd',
  };
  const target = targets[kind] || targets.relative;
  send(res, 200, page('Refresh Header', '<h1>Refresh Header</h1>'), {
    refresh: '0; url=' + target,
  });
}

/* The Refresh header page inside a nested frame (NEW-T21). */
export function handleRefreshHeaderFrame(res) {
  send(
    res,
    200,
    page(
      'Refresh Header Frame',
      '<h1>Refresh Header Frame</h1>' +
        '<iframe id="nested" src="/refresh-header?kind=absolute" ' +
        'style="width:300px;height:100px"></iframe>'
    )
  );
}

/*
 * A meta refresh a script creates and inserts deep in the body
 * (NEW-T21), and the same inside a nested frame: neither the
 * head nor a direct body child, in either frame.
 */
export function handleDynamicMeta(res) {
  send(
    res,
    200,
    page(
      'Dynamic Meta',
      '<h1>Dynamic Meta</h1>' +
        '<div><div><div id="deep"></div></div></div>' +
        '<button id="insert-meta">insert meta</button>' +
        '<iframe id="nested" src="/dynamic-meta-inner" ' +
        'style="width:300px;height:100px"></iframe>' +
        '<script>' +
        "document.getElementById('insert-meta').addEventListener('click', function () {" +
        "  var m = document.createElement('meta');" +
        "  m.content = '0;url=/p3';" +
        "  m.httpEquiv = 'refresh';" +
        "  document.getElementById('deep').appendChild(m);" +
        '});' +
        '</script>'
    )
  );
}

export function handleDynamicMetaInner(res) {
  send(
    res,
    200,
    page(
      'Dynamic Meta Inner',
      '<h1>Dynamic Meta Inner</h1>' +
        '<div><div><div id="deep"></div></div></div>' +
        '<button id="insert-meta">insert meta</button>' +
        '<script>' +
        "document.getElementById('insert-meta').addEventListener('click', function () {" +
        "  var m = document.createElement('meta');" +
        "  m.setAttribute('http-equiv', 'refresh');" +
        "  m.setAttribute('content', '0;url=/inner');" +
        "  document.getElementById('deep').appendChild(m);" +
        '});' +
        '</script>'
    )
  );
}

/*
 * A sandboxed frame (NEW-T22): allow-scripts only, so top
 * navigation, pop-ups, forms, downloads and modals are all
 * restricted. The inner page offers one of each; a spec drives
 * them and judges that none takes effect, while a plain self
 * link in the same frame still navigates the frame.
 */
export function handleSandboxFrame(res) {
  send(
    res,
    200,
    page(
      'Sandbox Frame',
      '<h1>Sandbox Frame</h1>' +
        '<iframe id="nested" sandbox="allow-scripts" src="/sandbox-inner" ' +
        'style="width:400px;height:300px"></iframe>'
    )
  );
}

export function handleSandboxInner(res) {
  send(
    res,
    200,
    page(
      'Sandbox Inner',
      '<h1>Sandbox Inner</h1>' +
        '<a id="top-link" href="/p3" target="_top">top</a><br>' +
        '<a id="blank-link" href="/p3" target="_blank">blank</a><br>' +
        '<a id="self-link" href="/inner">self</a><br>' +
        '<a id="download-link" href="/file.txt" download>download</a><br>' +
        '<button id="open-blank">window.open blank</button>' +
        '<button id="open-top">window.open top</button>' +
        '<button id="alert-btn">alert</button>' +
        '<form id="sandbox-form" method="post" action="/post">' +
        '<input name="a" value="1">' +
        '<button id="sandbox-submit" type="submit">submit</button></form>' +
        '<script>' +
        "document.getElementById('open-blank').addEventListener('click', function () { window.open('/p3', '_blank'); });" +
        "document.getElementById('open-top').addEventListener('click', function () { window.open('/p3', '_top'); });" +
        "document.getElementById('alert-btn').addEventListener('click', function () { window.__alerted = true; alert('sandbox'); window.__alertReturned = true; });" +
        '</script>'
    )
  );
}

/*
 * Sandboxed srcdoc frames (NEW-T22): one per sandbox token set,
 * each offering the same pop-up, named, top, parent and form
 * targets and a window.open button, so a spec drives them and
 * judges which the tokens allow. The page itself offers a named
 * link, so a srcdoc frame's link to that name has an existing
 * tab to reuse.
 */
export function handleSrcdocSandbox(res) {
  const inner =
    '<a id="blank" href="/p3" target="_blank">blank</a><br>' +
    '<a id="named-new" href="/p3" target="srcdocNamed">named new</a><br>' +
    '<a id="named-exist" href="/p3" target="srcdocExist">named exist</a><br>' +
    '<a id="top" href="/p3" target="_top">top</a><br>' +
    '<a id="parent" href="/inner" target="_parent">parent</a><br>' +
    '<a id="ext-top" href="yoroxytest://open" target="_top">ext top</a><br>' +
    '<a id="ext-parent" href="yoroxytest://open" ' +
    'target="_parent">ext parent</a><br>' +
    '<a id="ext-blank" href="yoroxytest://open" ' +
    'target="_blank">ext blank</a><br>' +
    '<a id="ext-named" href="yoroxytest://open" ' +
    'target="srcdocExtNamed">ext named</a><br>' +
    '<a id="ext-self" href="yoroxytest://open">ext self</a><br>' +
    '<a id="ext-mailto-self" ' +
    'href="mailto:a@example.com">ext mailto self</a><br>' +
    '<form action="yoroxytest://open">' +
    '<button id="ext-form-self" type="submit">ext form self</button>' +
    '</form>' +
    '<form action="yoroxytest://open" target="_top">' +
    '<button id="ext-form-top" type="submit">ext form top</button>' +
    '</form>' +
    '<button id="open-blank">window.open blank</button>' +
    '<form method="post" action="/post" target="_blank">' +
    '<button id="form-submit" type="submit">form</button></form>' +
    '<script>' +
    "document.getElementById('open-blank').addEventListener('click'," +
    " function () { window.open('/p3', '_blank'); });" +
    '</' + 'script>';
  const escaped = inner
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const frame = (id, sandbox) =>
    '<iframe id="' + id + '" name="' + id + '"' +
    (sandbox ? ' sandbox="' + sandbox + '"' : '') +
    ' srcdoc="' + escaped + '" style="width:300px;height:160px"></iframe>';
  send(
    res,
    200,
    page(
      'Srcdoc Sandbox',
      '<h1>Srcdoc Sandbox</h1>' +
        '<a id="exist-link" href="/inner" target="srcdocExist">exist</a><br>' +
        frame('sd-pop', 'allow-scripts allow-popups allow-forms') +
        frame('sd-escape', 'allow-scripts allow-popups allow-forms ' +
          'allow-popups-to-escape-sandbox') +
        frame('sd-nopop', 'allow-scripts') +
        frame('sd-none', null) +
        frame('sd-top', 'allow-scripts allow-top-navigation') +
        frame('sd-forms', 'allow-scripts allow-forms') +
        frame('sd-custom', 'allow-scripts allow-forms ' +
          'allow-top-navigation-to-custom-protocols') +
        frame('sd-byua', 'allow-scripts allow-forms ' +
          'allow-top-navigation-by-user-activation')
    )
  );
}

/*
 * A redirect to a non-http(s) scheme (NEW-T21): the tab must
 * settle on an error document and stop loading, not navigate
 * to the scheme or sit loading.
 */
export function handleRedirectSpecial(res, kind) {
  const targets = {
    file: 'file:///etc/passwd',
    data: 'data:text/html,<h1>Redirect Data</h1>',
    about: 'about:blank',
    javascript: 'javascript:void(0)',
    chrome: 'chrome://settings',
  };
  send(res, 302, '', { location: targets[kind] || targets.file });
}

/*
 * Detached-link and javascript:-target clicks, a POST form for
 * modifier clicks, and window.open feature forms (NEW-T22).
 */
export function handleClickForms(res) {
  send(
    res,
    200,
    page(
      'Click Forms',
      '<h1>Click Forms</h1>' +
        '<button id="detached-blank">detached blank</button>' +
        '<a id="js-blank" href="javascript:void(0)" target="_blank">js blank</a><br>' +
        '<button id="open-features">open noopener noreferrer</button>' +
        '<button id="open-features-false">open noopener=false</button>' +
        '<form id="post-form" method="post" action="/post">' +
        '<input name="a" value="1">' +
        '<button id="post-submit" type="submit">post</button></form>' +
        '<form id="external-form" method="get" action="unknownapp456:open">' +
        '<input name="a" value="1">' +
        '<button id="external-submit" type="submit">external</button></form>' +
        '<script>' +
        "document.getElementById('detached-blank').addEventListener('click', function () {" +
        "  var a = document.createElement('a');" +
        "  a.href = '/p3'; a.target = '_blank'; a.click();" +
        '});' +
        "document.getElementById('open-features').addEventListener('click', function () {" +
        "  window.open('/opener-probe', '_blank', 'noopener noreferrer');" +
        '});' +
        "document.getElementById('open-features-false').addEventListener('click', function () {" +
        "  window.open('/opener-probe', '_blank', 'noopener=false');" +
        '});' +
        '</script>'
    )
  );
}

/*
 * A heavy single-page app in miniature, as the page's own script:
 * many pushState / hash steps with popstate recording, the location
 * fields a site reads, a WebSocket address derived from location,
 * a favicon link added (and later switched) after load, and bulk
 * DOM creation. Specs drive the buttons; nothing here runs through
 * a test harness's evaluate, so the script is rewritten exactly as
 * a site's is.
 */
export function handleHeavyProbe(res) {
  send(
    res,
    200,
    page(
      'Heavy Probe',
      '<h1>Heavy Probe</h1><p id="marker">kept</p><div id="root"></div>' +
        '<button id="push-many">push many</button>' +
        '<button id="hash-many">hash many</button>' +
        '<button id="add-icon">add icon</button>' +
        '<button id="switch-icon">switch icon</button>' +
        '<button id="ws-probe">websocket</button>' +
        '<button id="hist-back">back</button>' +
        '<button id="hist-forward">forward</button>' +
        '<button id="hist-go5">go -5</button>' +
        '<script>' +
        'window.__kept = "same document";' +
        'window.__initialState = history.state;' +
        'window.__events = [];' +
        'window.__loc = {' +
        '  href: location.href, pathname: location.pathname,' +
        '  search: location.search, hash: location.hash,' +
        '  host: location.host, hostname: location.hostname,' +
        '  port: location.port, protocol: location.protocol,' +
        '  origin: location.origin,' +
        '  wsFromHref: new URL("/compat-ws", location.href).href,' +
        '  wsFromHost: "ws://" + location.host + "/compat-ws"' +
        '};' +
        'window.addEventListener("popstate", function (e) {' +
        '  window.__events.push("pop:" + location.pathname + location.hash +' +
        '    ":" + JSON.stringify(e.state));' +
        '});' +
        'window.addEventListener("hashchange", function () {' +
        '  window.__events.push("hash:" + location.pathname + location.hash);' +
        '});' +
        'document.getElementById("push-many").addEventListener("click", function () {' +
        '  for (var i = 1; i <= 20; i++) {' +
        '    history.pushState({ n: i }, "", "/heavy-probe/" + i);' +
        '  }' +
        '});' +
        'document.getElementById("hash-many").addEventListener("click", function () {' +
        '  for (var i = 1; i <= 20; i++) {' +
        '    history.pushState({ n: i }, "", "#s" + i);' +
        '  }' +
        '});' +
        'document.getElementById("add-icon").addEventListener("click", function () {' +
        '  var link = document.createElement("link");' +
        '  link.rel = "icon"; link.id = "dyn-icon";' +
        '  link.href = "/icon-blue.png";' +
        '  document.head.appendChild(link);' +
        '});' +
        'document.getElementById("switch-icon").addEventListener("click", function () {' +
        '  var link = document.getElementById("dyn-icon");' +
        '  if (link) link.href = "/icon-green.png";' +
        '});' +
        'window.__ws = null;' +
        'document.getElementById("ws-probe").addEventListener("click", function () {' +
        '  try {' +
        '    var ws = new WebSocket(' +
        '      new URL("/compat-ws", location.href).href' +
        '        .replace(/^http/, "ws"));' +
        '    ws.onopen = function () { ws.send("ping"); };' +
        '    ws.onmessage = function (e) {' +
        '      window.__ws = "msg:" + e.data; ws.close();' +
        '    };' +
        '    ws.onerror = function () { window.__ws = "error"; };' +
        '  } catch (err) { window.__ws = "throw:" + String(err); }' +
        '});' +
        'document.getElementById("hist-back").addEventListener("click", function () { history.back(); });' +
        'document.getElementById("hist-forward").addEventListener("click", function () { history.forward(); });' +
        'document.getElementById("hist-go5").addEventListener("click", function () { history.go(-5); });' +
        'window.__benchDom = function (kind, count) {' +
        '  var root = document.getElementById("root");' +
        '  root.textContent = "";' +
        '  var start = performance.now();' +
        '  var frag = document.createDocumentFragment();' +
        '  for (var i = 0; i < count; i++) {' +
        '    var el = document.createElement(kind);' +
        '    if (kind === "a") el.href = "/p2?i=" + i;' +
        '    if (kind === "img") el.src = "/icon.png?i=" + i;' +
        '    el.textContent = "x" + i;' +
        '    frag.appendChild(el);' +
        '  }' +
        '  root.appendChild(frag);' +
        '  return performance.now() - start;' +
        '};' +
        '</script>'
    )
  );
}

/*
 * A page that pushStates while it is still loading (a slow image
 * holds the load event back): the initial entry and the pushed
 * entry are both the tab's history, as in a browser.
 */
export function handleSpaLoadPush(res, params) {
  const ms = Math.min(10000, Math.max(0,
    Number(params && params.get('ms')) || 1500));
  send(
    res,
    200,
    page(
      'SPA Load Push',
      '<h1>SPA Load Push</h1><p id="marker">kept</p>' +
        '<script>' +
        'window.__popstates = [];' +
        'addEventListener("popstate", function (e) {' +
        '  window.__popstates.push(e.state);' +
        '});' +
        'history.pushState({ step: "route" }, "", "/spa-load-push/route");' +
        '</script>' +
        '<img src="/slow?ms=' + ms + '" alt="">'
    )
  );
}

/* A module worker script that statically imports another module,
 * and the module it imports: the import request is the module
 * worker path's own generated request. */
export function handleModuleWorkerScript(res) {
  send(
    res,
    200,
    'import { value } from "/probe-module.js";' +
      'postMessage({ value: value, href: location.href });',
    { 'content-type': 'text/javascript' }
  );
}

export function handleProbeModule(res) {
  send(res, 200, 'export const value = "module-ok";', {
    'content-type': 'text/javascript',
  });
}

/* A shared worker that counts its connections, so a spec can tell
 * one shared instance (the count rises) from separate instances
 * (each answers 1). It also opens a WebSocket on 'open:<name>'
 * and pings it on 'ping:<name>', broadcasting '<name>:open',
 * '<name>:msg:<data>', '<name>:error' and '<name>:close:<code>'
 * to every connecting port, so a spec can watch the relay a
 * socket stands on when its creating document goes (NEW-T107). */
export function handleSharedCounterScript(res) {
  send(
    res,
    200,
    'var connections = 0;' +
      'var ports = [];' +
      'var sockets = {};' +
      'function broadcast(message) {' +
      '  ports.forEach(function (port) {' +
      '    try { port.postMessage(message); } catch (err) {}' +
      '  });' +
      '}' +
      'onconnect = function (e) {' +
      '  connections++;' +
      '  var port = e.ports[0];' +
      '  ports.push(port);' +
      '  port.onmessage = function (ev) {' +
      '    var data = String(ev.data);' +
      '    if (data.indexOf("open:") === 0) {' +
      '      var name = data.slice(5);' +
      '      var ws = new WebSocket(' +
      '        location.origin.replace(/^http/, "ws") + "/compat-ws");' +
      '      sockets[name] = ws;' +
      '      ws.onopen = function () { broadcast(name + ":open"); };' +
      '      ws.onmessage = function (m) {' +
      '        broadcast(name + ":msg:" + m.data); };' +
      '      ws.onerror = function () { broadcast(name + ":error"); };' +
      '      ws.onclose = function (c) {' +
      '        broadcast(name + ":close:" + c.code); };' +
      '    } else if (data.indexOf("ping:") === 0) {' +
      '      var target = sockets[data.slice(5)];' +
      '      if (target) target.send("ping");' +
      '    } else {' +
      '      port.postMessage(connections);' +
      '    }' +
      '  };' +
      '  port.start();' +
      '};',
    { 'content-type': 'text/javascript' }
  );
}


/* A page whose inline module script statically imports a module. */
export function handleModuleImportPage(res) {
  send(
    res,
    200,
    page(
      'Module Import',
      '<h1>Module Import</h1>' +
        '<script type="module">' +
        'import { value } from "/probe-module.js";' +
        'window.__modVal = value;' +
        '</script>'
    )
  );
}

/* Import-map probe (NEW-T44): an exact entry, a trailing-slash
 * prefix entry, a null entry and a scope, exercised by dynamic
 * import() and import.meta.resolve() in the page's own module and
 * in a module under the scope. */
export function handleImportmapProbe(res) {
  send(
    res,
    200,
    page(
      'Import Map',
      '<h1>Import Map</h1>' +
        '<script type="importmap">' +
        JSON.stringify({
          imports: {
            pkg: '/probe-module.js',
            'pkg/': '/im-lib/',
            blocked: null,
          },
          scopes: {
            '/im-scoped/': {
              'scoped-pkg': '/probe-module.js',
              'pkg/': '/im-scoped-lib/',
            },
          },
        }) +
        '</script>' +
        '<script type="module">' +
        'window.__im = {};' +
        'const att = async (n, f) => { try { window.__im[n] = await f(); }' +
        ' catch (e) { window.__im[n] = "ERR " + e.name; } };' +
        'window.__imReady = (async () => {' +
        'await att("resolveExact", () => import.meta.resolve("pkg"));' +
        'await att("resolvePrefix", () => import.meta.resolve("pkg/probe-module.js"));' +
        'await att("resolveBlocked", () => import.meta.resolve("blocked"));' +
        'await att("resolveBare", () => import.meta.resolve("unregistered"));' +
        'await att("resolveRelative", () => import.meta.resolve("./probe-module.js"));' +
        'await att("importPrefix", async () => (await import("pkg/probe-module.js")).value);' +
        'await att("importBlocked", async () => (await import("blocked")).value);' +
        'await att("importBare", async () => (await import("unregistered")).value);' +
        '})();' +
        '</script>' +
        '<script type="module" src="/im-scoped/main.js"></script>' +
        '<script>' +
        'window.__parentMsgs = [];' +
        'addEventListener("message", (e) => {' +
        ' window.__parentMsgs.push({ data: e.data, origin: e.origin }); });' +
        'window.__sendMsgs = async (A, B) => {' +
        ' const mk = (id, src, sandbox) => new Promise((resolve) => {' +
        '  const el = document.createElement("iframe"); el.id = id;' +
        '  if (sandbox) el.setAttribute("sandbox", sandbox);' +
        '  el.src = src; el.onload = () => resolve(el);' +
        '  document.body.append(el); setTimeout(() => resolve(el), 5000); });' +
        ' const cross = await mk("msg-cross", B + "/msg-frame");' +
        ' const sand = await mk("msg-sand", A + "/msg-frame", "allow-scripts");' +
        ' cross.contentWindow.postMessage("to-cross-star", "*");' +
        ' cross.contentWindow.postMessage("to-cross-B", B);' +
        ' cross.contentWindow.postMessage("to-cross-A", A);' +
        ' cross.contentWindow.postMessage("to-cross-slash", "/");' +
        ' sand.contentWindow.postMessage("to-sand-star", "*");' +
        ' sand.contentWindow.postMessage("to-sand-A", A);' +
        ' sand.contentWindow.postMessage("to-sand-slash", "/");' +
        ' window.postMessage("to-self-star", "*");' +
        ' window.postMessage("to-self-slash", "/");' +
        ' window.postMessage("to-self-A", A);' +
        ' window.postMessage("to-self-B", B);' +
        '};' +
        '</script>'
    )
  );
}

export function handleImportmapScopedMain(res) {
  send(
    res,
    200,
    'window.__scoped = {};' +
      'const att = async (n, f) => { try { window.__scoped[n] = await f(); }' +
      ' catch (e) { window.__scoped[n] = "ERR " + e.name; } };' +
      'window.__scopedReady = (async () => {' +
      'await att("resolveScoped", () => import.meta.resolve("scoped-pkg"));' +
      'await att("resolvePrefix", () => import.meta.resolve("pkg/probe-module.js"));' +
      'await att("importScoped", async () => (await import("scoped-pkg")).value);' +
      'await att("importPrefix", async () => (await import("pkg/probe-module.js")).value);' +
      '})();',
    { 'content-type': 'text/javascript' }
  );
}

/* Message-recording frame (NEW-T44): what postMessage delivered,
 * with the origin and source identity the recipient saw. */
export function handleMsgFrame(res) {
  send(
    res,
    200,
    page(
      'Msg Frame',
      '<h1>Msg Frame</h1>' +
        '<script>window.__msgs = [];' +
        'addEventListener("message", (e) => {' +
        'window.__msgs.push({ data: e.data, origin: e.origin,' +
        ' sourceIsParent: e.source === parent,' +
        ' sourceIsSelf: e.source === window });' +
        '});' +
        'window.__sendToParent = (A) => {' +
        ' parent.postMessage("from-frame-star", "*");' +
        ' parent.postMessage("from-frame-slash", "/");' +
        ' parent.postMessage("from-frame-A", A); };' +
        '</script>'
    )
  );
}

/* Frame-isolation probe (SEC-T1): an embedder with a sibling frame
 * and five child variants (same/cross origin, sandboxed with and
 * without allow-same-origin). Each child's own script probes what
 * it can reach through parent/top/descriptor routes and records
 * plain results on window.__iso; the embedder records messages
 * and source identity on window.__isoMsgs and probes the children
 * back through contentWindow/contentDocument/frames/named access. */
export function handleIsoChild(res) {
  send(
    res,
    200,
    page(
      'Iso Child',
      '<h1>Iso Child</h1><script>' +
        'window.__isoMsgs = [];' +
        'addEventListener("message", (e) => {' +
        ' let doc; try { doc = e.source.document.title; }' +
        ' catch (err) { doc = "ERR " + err.name; }' +
        ' window.__isoMsgs.push({ data: e.data, origin: e.origin,' +
        '  sourceIsParent: e.source === parent,' +
        '  sourceIsSelf: e.source === window, sourceDoc: doc });' +
        '});' +
        'window.__iso = { variant: new URLSearchParams(location.search).get("v") };' +
        'const t = (n, f) => { try { window.__iso[n] = String(f()); }' +
        ' catch (e) { window.__iso[n] = "ERR " + e.name; } };' +
        't("parentDoc", () => parent.document.title);' +
        't("topDoc", () => top.document.title);' +
        't("parentLS", () => { parent.localStorage.setItem("iso-k", "v");' +
        ' return parent.localStorage.getItem("iso-k"); });' +
        't("parentSS", () => parent.sessionStorage.length);' +
        't("parentHref", () => parent.location.href);' +
        't("parentHistLen", () => parent.history.length);' +
        'window.__isoMutate = (kind) => { try {' +
        ' if (kind === "push") parent.history.pushState({}, "", "#iso-pushed");' +
        ' else if (kind === "hash") parent.location.hash = "iso-hash";' +
        ' return "done"; } catch (e) { return "ERR " + e.name; } };' +
        't("feOwner", () => frameElement ? frameElement.ownerDocument.title : null);' +
        't("gopdTopDoc", () => Object.getOwnPropertyDescriptor(window, "top").get.call(window).document.title);' +
        't("gopdParentDoc", () => Object.getOwnPropertyDescriptor(window, "parent").get.call(window).document.title);' +
        't("gopdsTopDoc", () => Object.getOwnPropertyDescriptors(window).top.get.call(window).document.title);' +
        't("reflectParentDoc", () => Reflect.get(window, "parent").document.title);' +
        't("computedParentDoc", () => window["par" + "ent"].document.title);' +
        't("spreadTopDoc", () => ({ ...window }).top.document.title);' +
        't("spreadParentDoc", () => ({ ...window }).parent.document.title);' +
        't("valuesParentDoc", () => Object.values(window).some((v) => {' +
        ' try { return !!(v && v.document && v.document.title === "Iso Embed"); }' +
        ' catch (e) { return false; } }));' +
        't("destructureTopDoc", () => { const { top: dt } = window; return dt.document.title; });' +
        't("siblingIndexDoc", () => parent.frames[1].document.title);' +
        't("siblingNamedDoc", () => parent.frames.isoSib.document.title);' +
        't("siblingParentNamedDoc", () => parent.isoSib.document.title);' +
        't("bareSiblingDoc", () => isoSib.document.title);' +
        't("parentLength", () => parent.length);' +
        't("parentClosed", () => parent.closed);' +
        't("parentName", () => parent.name);' +
        't("topLength", () => top.length);' +
        't("parentFocusType", () => typeof parent.focus);' +
        't("parentCloseType", () => typeof parent.close);' +
        't("framesIdentity", () => frames === window);' +
        't("historyIdentity", () => history === window.history);' +
        't("siblingPM", () => {' +
        ' parent.frames[1].postMessage("iso-sib-index", "*");' +
        ' parent.frames.isoSib.postMessage("iso-sib-named", "*");' +
        ' parent.isoSib.postMessage("iso-sib-parentnamed", "*");' +
        ' return "sent"; });' +
        't("parentPM", () => { parent.postMessage("iso-hello", "*"); return "sent"; });' +
        'window.__isoNav = (kind) => { try {' +
        ' if (kind === "parentAssign") parent.location.assign("/p3");' +
        ' else if (kind === "parentHrefSet") parent.location.href = "/p3";' +
        ' else if (kind === "topAssign") top.location.assign("/p3");' +
        ' else if (kind === "siblingAssign") parent.frames[1].location.href = "/p3";' +
        ' else if (kind === "parentClose") parent.close();' +
        ' return "done"; } catch (e) { return "ERR " + e.name; } };' +
        '</script>'
    )
  );
}

export function handleIsoEmbed(res) {
  send(
    res,
    200,
    page(
      'Iso Embed',
      '<h1>Iso Embed</h1>' +
        '<iframe name="isoParserEarly" sandbox="allow-scripts" ' +
        'srcdoc="&lt;title&gt;Parser Early&lt;/title&gt;"></iframe>' +
        '<script>' +
        'window.__isoParserEarly = (() => {' +
        ' const t = (f) => { try { return String(f()); }' +
        '  catch (e) { return "ERR " + e.name; } };' +
        ' return { namedDoc: t(() => window.isoParserEarly.document.title),' +
        '  framesDoc: t(() => frames.isoParserEarly.document.title) };' +
        '})();' +
        '</script><script>' +
        'window.__isoMsgs = [];' +
        'const IDS = ["same", "cross", "sand", "crossSand", "sandSame"];' +
        'addEventListener("message", (e) => {' +
        ' let doc; try { doc = e.source.document.title; }' +
        ' catch (err) { doc = "ERR " + err.name; }' +
        ' const matches = IDS.filter((id) => {' +
        '  const el = document.getElementById("iso-" + id);' +
        '  return el && e.source === el.contentWindow; });' +
        ' window.__isoMsgs.push({ data: e.data, origin: e.origin,' +
        '  sourceDoc: doc, sourceIsSelf: e.source === window, matches });' +
        ' if (e.data === "iso-hello") e.source.postMessage("iso-reply", "*");' +
        '});' +
        'const B = location.origin.replace("127.0.0.1", "localhost");' +
        'const mk = (id, src, sandbox) => new Promise((resolve) => {' +
        ' const el = document.createElement("iframe");' +
        ' el.id = "iso-" + id; el.name = "iso-" + id;' +
        ' if (sandbox) el.setAttribute("sandbox", sandbox);' +
        ' el.src = src; el.onload = () => resolve(el);' +
        ' document.body.append(el); setTimeout(() => resolve(el), 5000); });' +
        'window.__isoReady = (async () => {' +
        ' const sib = document.createElement("iframe");' +
        ' sib.name = "isoSib"; sib.src = "/msg-frame";' +
        ' document.body.append(sib);' +
        ' await new Promise((r) => { sib.onload = r; setTimeout(r, 5000); });' +
        ' await mk("same", "/iso-child?v=same", null);' +
        ' await mk("cross", B + "/iso-child?v=cross", null);' +
        ' await mk("sand", "/iso-child?v=sand", "allow-scripts");' +
        ' await mk("crossSand", B + "/iso-child?v=crossSand", "allow-scripts");' +
        ' await mk("sandSame", "/iso-child?v=sandSame",' +
        '  "allow-scripts allow-same-origin");' +
        ' return true; })();' +
        'window.__isoEmbedProbe = () => {' +
        ' const out = {};' +
        ' IDS.forEach((id, i) => {' +
        '  const el = document.getElementById("iso-" + id);' +
        '  const t = (n, f) => { try { out[id + ":" + n] = String(f()); }' +
        '   catch (e) { out[id + ":" + n] = "ERR " + e.name; } };' +
        '  t("cwDoc", () => el.contentWindow.document.title);' +
        '  t("cdTitle", () => el.contentDocument.title);' +
        '  t("framesDoc", () => frames[i + 2].document.title);' +
        '  t("indexDoc", () => window[i + 2].document.title);' +
        '  t("namedDoc", () => window["iso-" + id].document.title);' +
        '  t("cwLength", () => el.contentWindow.length);' +
        '  t("cwClosed", () => el.contentWindow.closed);' +
        '  t("cwName", () => el.contentWindow.name);' +
        ' });' +
        ' return out; };' +
        /* A child frame probed in its initial document, before
         * load, by every route that can name it: a sandboxed
         * child (src, srcdoc and about:blank forms) answers the
         * facade on each, as it does once loaded, while an
         * unsandboxed about:blank or cross-origin child's
         * initial document still stands on the embedder, as a
         * browser leaves it. window[index] stands native
         * throughout (SECURITY.md). Named access is probed
         * first, before contentWindow can hook the child. */
        'window.__isoEarly = () => {' +
        ' const out = {};' +
        ' const probe = (label, setup) => {' +
        '  const el = document.createElement("iframe");' +
        '  el.name = "isoEarly" + label; setup(el);' +
        '  document.body.append(el); const r = {};' +
        '  const t = (n, f) => { try { r[n] = String(f()); }' +
        '   catch (e) { r[n] = "ERR " + e.name; } };' +
        '  t("namedDoc", () => window[el.name].document.title);' +
        '  t("bareDoc", () => eval(el.name).document.title);' +
        '  t("framesDoc", () =>' +
        '   frames[frames.length - 1].document.title);' +
        '  t("cwDoc", () => el.contentWindow.document.title);' +
        '  t("cdTitle", () => el.contentDocument.title);' +
        '  t("namedWrite", () => { const d = window[el.name].document;' +
        '   d.body.innerHTML = "<p>written</p>";' +
        '   return d.body.innerHTML; });' +
        '  t("namedLS", () => { const ls = window[el.name].localStorage;' +
        '   ls.setItem("iso-early-" + label, label);' +
        '   return ls.getItem("iso-early-" + label); });' +
        '  t("indexDoc", () =>' +
        '   window[window.length - 1].document.title);' +
        '  out[label] = r; };' +
        ' probe("Sand", (el) => {' +
        '  el.setAttribute("sandbox", "allow-scripts");' +
        '  el.src = "/iso-child?v=earlySand"; });' +
        ' probe("SandSrcdoc", (el) => {' +
        '  el.setAttribute("sandbox", "allow-scripts");' +
        '  el.srcdoc = "<title>Early Srcdoc</title>hi"; });' +
        ' probe("SandBlank", (el) => {' +
        '  el.setAttribute("sandbox", "allow-scripts"); });' +
        ' probe("Blank", () => {});' +
        ' probe("Cross", (el) => {' +
        '  el.src = B + "/iso-child?v=earlyCross"; });' +
        ' return out; };' +
        /* Window-boundary probe: named child access after the
         * page claims and releases the name, replaceable
         * properties on this window and on a cross-origin
         * facade, immediate named-accessor removal on every
         * removal route, and attribute-name coercion. Run last:
         * the own-window replaceable section deletes native
         * accessors, as a browser page can. */
        'window.__isoWindowProbe = async () => {' +
        ' const out = {};' +
        ' const t = (n, f) => { try { out[n] = String(f()); }' +
        '  catch (e) { out[n] = "ERR " + e.name + ": " + e.message; } };' +
        ' const desc = (o, k) => { try {' +
        '  const d = Object.getOwnPropertyDescriptor(o, k);' +
        '  if (!d) return "none";' +
        '  return JSON.stringify({ get: d.get && d.get.name,' +
        '   set: d.set && d.set.name, enum: d.enumerable,' +
        '   conf: d.configurable, writ: d.writable,' +
        '   hasValue: "value" in d,' +
        '   val: "value" in d ? String(d.value) : undefined }); }' +
        '  catch (e) { return "ERR " + e.name; } };' +
        ' const mkCross = (name) => new Promise((resolve) => {' +
        '  const el = document.createElement("iframe");' +
        '  el.name = name; el.src = B + "/iso-child?v=" + name;' +
        '  el.onload = () => resolve(el);' +
        '  document.body.append(el);' +
        '  setTimeout(() => resolve(el), 4000); });' +
        ' const mkSame = (name) => new Promise((resolve) => {' +
        '  const el = document.createElement("iframe");' +
        '  el.name = name; el.src = "/iso-child?v=" + name;' +
        '  el.onload = () => resolve(el);' +
        '  document.body.append(el);' +
        '  setTimeout(() => resolve(el), 4000); });' +
        ' const xb = await mkCross("xbname");' +
        ' t("namedDoc", () => window.xbname.document.title);' +
        ' t("namedAssign", () => { window.xbname = 123;' +
        '  return window.xbname; });' +
        ' t("namedDelete", () => delete window.xbname);' +
        ' t("namedAfterDeleteDoc",' +
        '  () => window.xbname.document.title);' +
        ' t("namedAfterDeleteSame",' +
        '  () => window.xbname === xb.contentWindow);' +
        ' t("namedDefine", () => { Object.defineProperty(window,' +
        '  "xbname", { configurable: true, enumerable: true,' +
        '  writable: true, value: 456 }); return window.xbname; });' +
        ' t("namedDefineDelete", () => delete window.xbname);' +
        ' t("namedAfterDefineDeleteDoc",' +
        '  () => window.xbname.document.title);' +
        ' t("namedGetter", () => { Object.defineProperty(window,' +
        '  "xbname", { configurable: true,' +
        '  get: () => "GETTER" }); return window.xbname; });' +
        ' t("namedGetterDelete", () => delete window.xbname);' +
        ' t("namedAfterGetterDeleteDoc",' +
        '  () => window.xbname.document.title);' +
        ' t("namedDefineProps", () => {' +
        '  Object.defineProperties(window, { xbname:' +
        '  { configurable: true, value: 789 } });' +
        '  return window.xbname; });' +
        ' t("namedDefinePropsDelete", () => delete window.xbname);' +
        ' t("namedAfterDefinePropsDeleteDoc",' +
        '  () => window.xbname.document.title);' +
        ' t("namedNonconf", () => { Object.defineProperty(window,' +
        '  "xbname", { configurable: false, value: 111 });' +
        '  return window.xbname; });' +
        ' t("namedNonconfDelete", () => delete window.xbname);' +
        ' t("namedNonconfAfter", () => window.xbname);' +
        ' xb.remove();' +
        ' t("namedNonconfAfterRemove", () => window.xbname);' +
        /* Removal routes: the named value drops in the same
         * task, so typeof answers undefined and Object.keys
         * omits the name; `in` still answers true, the
         * non-configurable accessor's cost. */
        ' const mkSand = (name, host) => {' +
        '  const el = document.createElement("iframe");' +
        '  el.name = name;' +
        '  el.setAttribute("sandbox", "allow-scripts");' +
        '  (host || document.body).append(el); return el; };' +
        ' const gone = (name) => typeof window[name] + "/" +' +
        '  (name in window) + "/" +' +
        '  Object.keys(window).includes(name);' +
        ' const rmHost = document.createElement("div");' +
        ' document.body.append(rmHost);' +
        ' let rmEl = mkSand("rmRemove");' +
        ' t("rmRemoveBefore", () => gone("rmRemove"));' +
        ' rmEl.remove();' +
        ' t("rmRemove", () => gone("rmRemove"));' +
        ' rmEl = mkSand("rmChild", rmHost);' +
        ' rmHost.removeChild(rmEl);' +
        ' t("rmChild", () => gone("rmChild"));' +
        ' rmEl = mkSand("rmText", rmHost);' +
        ' rmHost.textContent = "";' +
        ' t("rmText", () => gone("rmText"));' +
        ' rmEl = mkSand("rmInner", rmHost);' +
        ' rmHost.innerHTML = "";' +
        ' t("rmInner", () => gone("rmInner"));' +
        ' rmEl = mkSand("rmReplace", rmHost);' +
        ' rmHost.replaceChildren();' +
        ' t("rmReplace", () => gone("rmReplace"));' +
        ' rmEl = mkSand("rmWith", rmHost);' +
        ' rmEl.replaceWith(document.createElement("span"));' +
        ' t("rmWith", () => gone("rmWith"));' +
        ' rmEl = mkSand("rmOuter", rmHost);' +
        ' rmEl.outerHTML = "<span>x</span>";' +
        ' t("rmOuter", () => gone("rmOuter"));' +
        ' rmEl = mkSand("rmAncestor", rmHost);' +
        ' rmHost.remove();' +
        ' t("rmAncestor", () => gone("rmAncestor"));' +
        ' document.body.append(rmHost);' +
        ' t("rmAncestorReadd", () => gone("rmAncestor"));' +
        ' rmEl.removeAttribute("name");' +
        ' rmEl.setAttribute("name", "rmRenamed");' +
        ' t("rmRenamed", () => gone("rmRenamed"));' +
        ' t("rmRenamedDoc",' +
        '  () => window.rmRenamed.document.title);' +
        ' rmEl.name = "";' +
        ' t("rmNameEmpty", () => gone("rmRenamed"));' +
        ' rmHost.remove();' +
        /* Attribute-name coercion and fake-node validation. */
        ' const div = document.createElement("div");' +
        ' t("setAttrObj", () => {' +
        '  div.setAttribute({ toString: () => "data-x" }, "1");' +
        '  return div.getAttribute("data-x"); });' +
        ' t("getAttrObj",' +
        '  () => div.getAttribute({ toString: () => "data-x" }));' +
        ' t("hasAttrObj",' +
        '  () => div.hasAttribute({ toString: () => "data-x" }));' +
        ' t("removeAttrObj", () => {' +
        '  div.removeAttribute({ toString: () => "data-x" });' +
        '  return div.hasAttribute("data-x"); });' +
        ' t("setAttrNSObj", () => { div.setAttributeNS(null,' +
        '  { toString: () => "data-y" }, "2");' +
        '  return div.getAttribute("data-y"); });' +
        ' t("getAttrNSObj", () => div.getAttributeNS(null,' +
        '  { toString: () => "data-y" }));' +
        ' t("appendFake", () => { div.appendChild({ nodeType: 1,' +
        '  get localName() { throw new Error("getter-boom"); } });' +
        '  return "ok"; });' +
        ' t("innerObj", () => { const host =' +
        '  document.createElement("div"); document.body.append(host);' +
        '  host.innerHTML = { toString: () =>' +
        '   "<iframe name=\\"objFrame\\" sandbox=\\"allow-scripts\\">' +
        '   </iframe>" };' +
        '  const doc = (() => { try {' +
        '   return String(window.objFrame.document.title); }' +
        '   catch (e) { return "ERR " + e.name; } })();' +
        '  const same = window.objFrame ===' +
        '   host.querySelector("iframe").contentWindow;' +
        '  host.remove(); return doc + "/" + same; });' +
        /* A cross-origin facade: assignment, strict assignment,
         * delete and defineProperty answer as a browser answers
         * for a cross-origin window. */
        ' const fc = await mkCross("xbfacade");' +
        ' const cw = fc.contentWindow;' +
        ' for (const k of ["parent", "top", "frames", "self",' +
        '  "window", "opener", "length", "closed"]) {' +
        '  t("cwAssign_" + k, () => { cw[k] = "MARK";' +
        '   return cw[k]; });' +
        '  t("cwStrict_" + k, () => { "use strict";' +
        '   cw[k] = "MARK"; return cw[k]; });' +
        '  t("cwDelete_" + k, () => delete cw[k]);' +
        '  t("cwDefine_" + k, () => { Object.defineProperty(cw, k,' +
        '   { configurable: true, value: "DEF" }); return cw[k]; });' +
        ' }' +
        ' t("cwLocationHrefDesc",' +
        '  () => desc(cw.location, "href"));' +
        ' t("cwSelfDesc", () => desc(cw, "self"));' +
        ' t("cwNameDesc", () => desc(cw, "name"));' +
        ' fc.remove();' +
        /* Plain-object and same-origin-child rewritten routes:
         * a claimed value reads back, deleting it answers
         * undefined, and a getter-only top/history refusal
         * names the raw property. */
        ' const obj = {};' +
        ' t("objParentAssign", () => { obj.parent = "MARK";' +
        '  return obj.parent; });' +
        ' t("objParentDelete", () => { const d = delete obj.parent;' +
        '  return d + "/" + obj.parent; });' +
        ' t("objTopAssign", () => { obj.top = "MARK";' +
        '  return obj.top; });' +
        ' t("objFramesAssign", () => { obj.frames = "MARK";' +
        '  return obj.frames; });' +
        ' t("objHistoryAssign", () => { obj.history = "MARK";' +
        '  return obj.history; });' +
        ' const obj2 = {};' +
        ' t("objDefineParent", () => {' +
        '  Object.defineProperty(obj2, "parent",' +
        '   { configurable: true, value: "DEF" });' +
        '  return obj2.parent; });' +
        ' t("objDefineParentDelete", () => {' +
        '  const d = delete obj2.parent;' +
        '  return d + "/" + obj2.parent; });' +
        ' const sameEl = await mkSame("xbsame");' +
        ' const sw = sameEl.contentWindow;' +
        ' t("sameParentAssign", () => { sw.parent = "MARK";' +
        '  return sw.parent; });' +
        ' t("sameParentDelete", () => { const d = delete sw.parent;' +
        '  return d + "/" + sw.parent; });' +
        ' t("sameFramesAssign", () => { sw.frames = "MARK";' +
        '  return sw.frames; });' +
        ' t("sameFramesDelete", () => { const d = delete sw.frames;' +
        '  return d + "/" + sw.frames; });' +
        ' t("sameTopAssign", () => { sw.top = "MARK";' +
        '  return typeof sw.top; });' +
        ' t("sameTopDelete", () => delete sw.top);' +
        ' t("sameHistoryDelete", () => {' +
        '  const d = delete sw.history;' +
        '  return d + "/" + typeof sw.history; });' +
        ' t("sameSelfAssign", () => { sw.self = "MARK";' +
        '  return sw.self; });' +
        ' t("sameDefineParent", () => {' +
        '  Object.defineProperty(sw, "parent",' +
        '   { configurable: true, value: "DEF" });' +
        '  return sw.parent; });' +
        ' t("sameDefineParentDelete", () => {' +
        '  const d = delete sw.parent;' +
        '  return d + "/" + sw.parent; });' +
        ' sameEl.remove();' +
        /* Own-window replaceable properties, literal and
         * computed, sloppy and strict. Destructive: last. */
        ' t("ownParentAssign", () => { window.parent = "MARK";' +
        '  return window.parent; });' +
        ' t("ownParentDelete", () => delete window.parent);' +
        ' t("ownParentAfterDelete", () => typeof window.parent);' +
        ' t("ownParentStrict", () => { "use strict";' +
        '  window.parent = "MARK2"; return window.parent; });' +
        ' t("ownParentStrictDelete", () => delete window.parent);' +
        ' t("ownFramesAssign", () => { window.frames = "MARK";' +
        '  return window.frames; });' +
        ' t("ownFramesDelete", () => delete window.frames);' +
        ' t("ownFramesAfterDelete", () => typeof window.frames);' +
        ' t("ownTopAssign", () => { window.top = "MARK";' +
        '  return window.top === window; });' +
        ' t("ownTopStrict", () => { "use strict";' +
        '  window.top = "MARK"; return window.top; });' +
        ' t("ownTopDelete", () => delete window.top);' +
        ' for (const k of ["self", "opener", "length"]) {' +
        '  t("ownAssign_" + k, () => { window[k] = "MARK";' +
        '   return window[k]; });' +
        '  t("ownDelete_" + k, () => delete window[k]);' +
        '  t("ownAfterDelete_" + k, () => typeof window[k]);' +
        ' }' +
        ' t("ownWindowStrict", () => { "use strict";' +
        '  window.window = "MARK"; return window.window; });' +
        ' t("ownComputedParentAssign", () => {' +
        '  window["par" + "ent"] = "CMARK";' +
        '  return window.parent + "/" + parent; });' +
        ' t("ownComputedParentDelete", () => {' +
        '  const d = delete window["par" + "ent"];' +
        '  return d + "/" + typeof window.parent; });' +
        ' t("ownBareParentAssign", () => { parent = "BMARK";' +
        '  return parent + "/" + window.parent; });' +
        ' t("ownHistoryAssign", () => { window.history = "MARK";' +
        '  return typeof window.history; });' +
        ' t("ownHistoryDelete", () => {' +
        '  const d = delete window.history;' +
        '  return d + "/" + typeof window.history; });' +
        ' t("ownHistoryReassign", () => {' +
        '  window.history = "MARK"; return window.history; });' +
        ' t("ownLocationDelete", () => delete window.location);' +
        ' t("ownFramesComputedAssign", () => {' +
        '  window["fram" + "es"] = "MARK";' +
        '  return window.frames + "/" + frames; });' +
        ' t("ownEvalAssign", () => { window.eval = "MARK";' +
        '  return window.eval; });' +
        ' return out; };' +
        '</script>'
    )
  );
}

/*
 * An SVG document naming absolute destinations in every form it
 * loads or navigates through: a stylesheet instruction, a style
 * @import, image href and xlink:href, an external script href, an
 * inline CDATA script fetching, and a link (NEW-T61).
 */
export function handleXmlSvgDoc(res, origin) {
  send(
    res,
    200,
    '<?xml version="1.0" encoding="UTF-8"?>' +
      `<?xml-stylesheet type="text/css" href="${origin}/probe.css?kw=t61-svg-pi"?>` +
      '<svg xmlns="http://www.w3.org/2000/svg" ' +
      'xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="80">' +
      '<title>XML SVG Doc</title>' +
      `<style>@import "${origin}/probe.css?kw=t61-svg-import";</style>` +
      `<image href="${origin}/icon.png?kw=t61-svg-image" width="10" height="10"/>` +
      `<image xlink:href="${origin}/icon-blue.png?kw=t61-svg-xlink" width="10" height="10"/>` +
      `<script href="${origin}/probe-script.js?kw=t61-svg-script"/>` +
      '<script><![CDATA[window.__xmlInline = "svg";' +
      `fetch("${origin}/p2?kw=t61-svg-fetch").then((r) => r.text())` +
      '.then(() => { window.__xmlFetched = "svg"; });]]></script>' +
      `<a href="${origin}/p2?kw=t61-svg-link"><text x="0" y="40">go</text></a>` +
      '</svg>',
    { 'content-type': 'image/svg+xml' }
  );
}

/*
 * An XHTML document naming absolute destinations: a stylesheet
 * link, an external script, an image, an inline CDATA script
 * fetching, and a link (NEW-T61).
 */
export function handleXmlXhtmlDoc(res, origin) {
  send(
    res,
    200,
    '<?xml version="1.0"?>' +
      '<html xmlns="http://www.w3.org/1999/xhtml"><head>' +
      '<title>XML XHTML Doc</title>' +
      `<link rel="stylesheet" href="${origin}/probe.css?kw=t61-xhtml-css"/>` +
      `<script src="${origin}/probe-script.js?kw=t61-xhtml-script"></script>` +
      '</head><body><h1 id="marker">xhtml</h1>' +
      `<img src="${origin}/icon.png?kw=t61-xhtml-img" alt=""/>` +
      '<br/>' +
      '<script><![CDATA[window.__xmlInline = "xhtml";' +
      `fetch("${origin}/p2?kw=t61-xhtml-fetch").then((r) => r.text())` +
      '.then(() => { window.__xmlFetched = "xhtml"; });]]></script>' +
      `<a href="${origin}/p2?kw=t61-xhtml-link">go</a>` +
      '</body></html>',
    { 'content-type': 'application/xhtml+xml' }
  );
}

/*
 * An XML document naming XSLT stylesheets in both
 * xml-stylesheet types beside a CSS one: the stylesheet
 * itself includes another sheet and reads a document by
 * absolute address, the fetches a browser makes itself
 * outside the service worker in Firefox (NEW-T69).
 */
export function handleXmlXsltDoc(res, origin) {
  send(
    res,
    200,
    '<?xml version="1.0" encoding="UTF-8"?>' +
      `<?xml-stylesheet type="text/xsl" ` +
      `href="${origin}/probe.xsl?kw=t69-xslt"?>` +
      `<?xml-stylesheet type="application/xslt+xml" ` +
      `href="${origin}/probe.xsl?kw=t69-xslt2"?>` +
      `<?xml-stylesheet type="text/css" ` +
      `href="${origin}/probe.css?kw=t69-xslt-css"?>` +
      '<doc><title>XML XSLT Doc</title></doc>',
    { 'content-type': 'application/xml' }
  );
}

export function handleProbeXsl(res, origin) {
  send(
    res,
    200,
    '<?xml version="1.0"?>' +
      '<xsl:stylesheet version="1.0" ' +
      'xmlns:xsl="http://www.w3.org/1999/XSL/Transform">' +
      `<xsl:include href="${origin}/probe.xsl?kw=t69-include"/>` +
      '<xsl:template match="/"><html><body>' +
      `<xsl:value-of select="document('${origin}/p2?kw=t69-document')"/>` +
      '</body></html></xsl:template></xsl:stylesheet>',
    { 'content-type': 'text/xsl' }
  );
}

/* The same XSLT instruction on a document DOMParser refuses,
 * so the markup rewriter's XML mode answers it (NEW-T69). */
export function handleXmlXsltMalformed(res, origin) {
  send(
    res,
    200,
    '<?xml version="1.0"?>' +
      `<?xml-stylesheet type="text/xsl" ` +
      `href="${origin}/probe.xsl?kw=t69-xslt-malformed"?>` +
      '<doc><title>unclosed</doc>',
    { 'content-type': 'application/xml' }
  );
}

/* The SVG and XHTML documents in nested frames (NEW-T61). */
export function handleXmlDocFrame(res) {
  send(
    res,
    200,
    page(
      'XML Doc Frame',
      '<h1>XML Doc Frame</h1>' +
        '<iframe id="svg-frame" src="/xml-svg-doc" ' +
        'style="width:200px;height:120px"></iframe>' +
        '<iframe id="xhtml-frame" src="/xml-xhtml-doc" ' +
        'style="width:200px;height:120px"></iframe>'
    )
  );
}

/*
 * A page whose Link header preloads an image through an
 * imagesrcset parameter naming absolute candidates, beside a
 * stylesheet preload whose quoted title carries a comma and a
 * semicolon; the page reads its own Link header back through a
 * fetch (NEW-T61).
 */
export function handleLinkImagesrcset(res, origin) {
  send(
    res,
    200,
    page(
      'Link Imagesrcset',
      '<h1>Link Imagesrcset</h1>' +
        '<script>window.__linkHeader = ' +
        'fetch("/link-imagesrcset?read=1")' +
        '.then((r) => r.headers.get("link"));' +
        '</script>'
    ),
    {
      link:
        `<${origin}/icon.png?kw=t61-link-main>; rel=preload; as=image; ` +
        `imagesrcset="${origin}/icon.png?kw=t61-link-srcset 1x, ` +
        `${origin}/icon-blue.png?kw=t61-link-srcset2 2x", ` +
        `<${origin}/probe.css?kw=t61-link-css>; rel=preload; as=style; ` +
        'title="a,b;c"',
    }
  );
}

/* The test font, served as a site font so a FontFace load can
 * succeed through the proxy (NEW-T62). */
let probeFont = null;
export function handleProbeFont(res) {
  if (!probeFont) {
    probeFont = fs.readFileSync(
      new URL('../../../fonts/dejavu-sans.woff2', import.meta.url));
  }
  send(res, 200, probeFont, {
    'content-type': 'font/woff2',
    'access-control-allow-origin': '*',
  });
}

/* A classic worker script loading the test font by relative
 * addresses, reporting each load, its performance entries and
 * whether IdleDetector stands in its scope (NEW-T62). */
export function handleFontWorkerScript(res) {
  send(
    res,
    200,
    '(async () => {' +
      'const out = { idle: typeof self.IdleDetector };' +
      'for (const [key, src] of [' +
      '["rootRel", "url(/probe-font.woff2)"],' +
      '["plainRel", "url(probe-font.woff2)"]]) {' +
      'try {' +
      'const face = new FontFace("wf-" + key, src);' +
      'await face.load();' +
      'out[key] = face.status;' +
      '} catch (err) { out[key] = "err:" + err.name; }' +
      '}' +
      'out.entries = performance.getEntries()' +
      '.map((entry) => entry.name);' +
      'postMessage(out);' +
      '})();',
    { 'content-type': 'text/javascript' }
  );
}

/* A worker script that throws, so the page reads the error
 * event filename (NEW-T62). */
export function handleThrowWorkerScript(res) {
  send(res, 200, 'throw new Error("boom-t62");', {
    'content-type': 'text/javascript',
  });
}

/* A page that starts a blob worker loading the test font by its
 * absolute address and reports the outcome to its embedder, for
 * a sandbox-opaque frame whose document the spec cannot read
 * directly (NEW-T62). */
export function handleSandboxFontFrame(res, origin) {
  send(
    res,
    200,
    page(
      'Sandbox Font Frame',
      '<h1>Sandbox Font Frame</h1>' +
        '<script>' +
        'var code = "(async () => {" +' +
        '"try {" +' +
        '"const face = new FontFace(\\"wf\\", ' +
        '\\"url(' + origin + '/probe-font.woff2)\\");" +' +
        '"await face.load();" +' +
        '"postMessage({ status: face.status });" +' +
        '"} catch (err) { postMessage({ status: \\"err:\\" + err.name }); }" +' +
        '"})();";' +
        'var worker = new Worker(URL.createObjectURL(' +
        'new Blob([code], { type: "text/javascript" })));' +
        'worker.onmessage = function (event) {' +
        'parent.postMessage({ sandboxFont: event.data.status }, "*");' +
        '};' +
        'worker.onerror = function (event) {' +
        'parent.postMessage(' +
        '{ sandboxFont: "worker-error:" + event.filename }, "*");' +
        '};' +
        '</script>'
    )
  );
}

/* A page whose import map carries a wrong integrity hash for
 * the module it maps; the import outcome stands on window
 * (NEW-T64). */
export function handleImportmapIntegrityProbe(res, origin) {
  send(
    res,
    200,
    page(
      'Importmap Integrity Probe',
      '<h1>Importmap Integrity Probe</h1>',
      '<script type="importmap">' +
        JSON.stringify({
          imports: { 'probe-mod': origin + '/probe-module.js' },
          integrity: {
            [origin + '/probe-module.js']:
              'sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
              'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
          },
        }) +
        '</script>' +
        '<script type="module">' +
        'window.__imIntegrity = import("probe-mod")' +
        '.then((m) => "ok:" + m.value)' +
        '.catch((err) => "err:" + err.name);' +
        'window.__imDynImport = () => import("dyn-mod");' +
        '</script>'
    )
  );
}

/* A page standing under an Integrity-Policy that blocks every
 * script destination without integrity metadata, the inject
 * scripts included, with the report-only form beside it
 * (NEW-T71). */
export function handleIntegrityPolicyPage(res) {
  send(
    res,
    200,
    page(
      'Integrity Policy Probe',
      '<h1>Integrity Policy Probe</h1>' +
        '<script>window.__ipInline = 1; ' +
        'window.__ipHref = location.href;</script>' +
        '<script src="/integrity-policy-script.js"></script>' +
        '<script>window.__ipFetch = fetch("/compat-echo")' +
        '.then((r) => "status:" + r.status)' +
        '.catch((err) => "err:" + err.name);</script>'
    ),
    {
      'integrity-policy': 'blocked-destinations=(script)',
      'integrity-policy-report-only': 'blocked-destinations=(script)',
      /* The rest of the response-header denylist NEW-T85
       * judges: client-hint requests, source-map pointers,
       * server timing and the report-only policy forms. */
      'accept-ch': 'Sec-CH-UA',
      'critical-ch': 'Sec-CH-UA',
      'sourcemap': '/integrity-policy-script.js.map',
      'x-sourcemap': '/integrity-policy-script.js.map',
      'server-timing': 'fixture;dur=1',
      'cross-origin-opener-policy-report-only':
        'same-origin; report-to="default"',
      'cross-origin-embedder-policy-report-only':
        'require-corp; report-to="default"',
      'document-policy-report-only':
        'oversized-images=(); report-to="default"',
      'permissions-policy-report-only':
        'camera=(); report-to="default"',
      /* Document-Isolation-Policy would cross-origin isolate
       * the proxied document on its own (NEW-T85). */
      'document-isolation-policy': 'isolate-and-require-corp',
      'document-isolation-policy-report-only':
        'isolate-and-require-corp; report-to="default"',
    }
  );
}

export function handleIntegrityPolicyScript(res) {
  send(res, 200, 'window.__ipExternal = 1;\n', {
    'content-type': 'text/javascript; charset=utf-8',
  });
}

/* A page whose referrer meta names no policy at all: a plain
 * address with a token in it, which no rewritten destination
 * may carry in its query (NEW-T71). */
export function handleReferrerMetaPage(res, origin) {
  send(
    res,
    200,
    page(
      'Referrer Meta Probe',
      '<h1>Referrer Meta Probe</h1>',
      '<meta name="referrer" content="' +
        origin + '/secret?token=t71-secret">'
    )
  );
}

/* A page carrying a meta Content-Security-Policy in its head
 * and another in its body, each naming script-src 'none'
 * (NEW-T72). */
export function handleMetaCspPage(res) {
  send(
    res,
    200,
    page(
      'Meta CSP Probe',
      '<h1>Meta CSP Probe</h1>' +
        '<meta http-equiv="Content-Security-Policy" ' +
        'content="script-src \'none\'">' +
        '<script>window.__metaCspInline = 1;</script>',
      '<meta http-equiv="Content-Security-Policy" ' +
        'content="script-src \'none\'">'
    )
  );
}

/* A page standing under the Referrer-Policy header the query
 * names, from a fixed set of header values (NEW-T71). */
export function handleReferrerHeaderPage(req, res, url) {
  const values = {
    'bogus-origin': 'bogus-token, origin',
    invalid: 'bogus-token',
    'never': 'never',
  };
  const value = values[url.searchParams.get('hdr')];
  send(
    res,
    200,
    page('Referrer Header Probe', '<h1>Referrer Header Probe</h1>'),
    value ? { 'referrer-policy': value } : {}
  );
}

/* The other loopback origin naming the same fixture: a
 * cross-origin address a spec can tell from this site's own. */
function otherOrigin(origin) {
  return origin.replace('127.0.0.1', 'localhost');
}

/* A page whose markup stands a data: document in an iframe and
 * a frame, each naming a cross-origin image and fetch, beside
 * a base64 and an XHTML form (NEW-T75). */
export function handleDataFramePage(res, origin) {
  const other = otherOrigin(origin);
  const doc =
    '<img src="' + other + '/compat-headers?case=data-static-img">' +
    '<script>fetch("' + other +
    '/compat-headers?case=data-static-fetch").catch(() => {});' +
    'parent.postMessage({ probe: "data-static", ' +
    'href: location.href, origin: location.origin }, "*");' +
    '<' + '/script>';
  const xhtml =
    '<html xmlns="http://www.w3.org/1999/xhtml"><body>' +
    '<img src="' + other + '/compat-headers?case=data-xhtml-img"/>' +
    '</body></html>';
  send(
    res,
    200,
    page(
      'Data Frame Probe',
      '<h1>Data Frame Probe</h1>' +
        '<iframe id="data-static" src="data:text/html,' +
        encodeURIComponent(doc) + '"></iframe>' +
        '<iframe id="data-b64" src="data:text/html;base64,' +
        Buffer.from(
          '<img src="' + other +
            '/compat-headers?case=data-b64-img">'
        ).toString('base64') + '"></iframe>' +
        '<iframe id="data-xhtml" ' +
        'src="data:application/xhtml+xml,' +
        encodeURIComponent(xhtml) + '"></iframe>'
    )
  );
}

export function handleDataFramesetPage(res, origin) {
  const other = otherOrigin(origin);
  send(
    res,
    200,
    '<!doctype html><html><head><title>Data Frameset</title></head>' +
      '<frameset cols="50%,50%">' +
      '<frame id="data-frame" src="data:text/html,' +
      encodeURIComponent(
        '<img src="' + other +
          '/compat-headers?case=data-frame-img">'
      ) + '">' +
      '<frame src="/p3">' +
      '</frameset></html>'
  );
}

/* A paint worklet module whose static import names the other
 * origin (NEW-T77). */
export function handlePaintWorkletImport(res, origin) {
  send(
    res,
    200,
    'import "' + otherOrigin(origin) +
      '/compat-headers?case=script-paint-worklet-import";' +
      'registerPaint("yoroxy-import", class { paint() {} });',
    { 'content-type': 'text/javascript' }
  );
}

/* An audio worklet module whose static import names the other
 * origin (NEW-T77). */
export function handleAudioWorkletImport(res, origin) {
  send(
    res,
    200,
    'import "' + otherOrigin(origin) +
      '/compat-headers?case=script-audio-worklet-import";' +
      'registerProcessor("yoroxy-import", ' +
      'class extends AudioWorkletProcessor { process() { return true; } });',
    { 'content-type': 'text/javascript' }
  );
}

/* A module worker script whose static import names the other
 * origin, for a dedicated and a shared entry alike (NEW-T78). */
export function handleModuleWorkerCross(res, origin) {
  send(
    res,
    200,
    'import "' + otherOrigin(origin) +
      '/compat-headers?case=script-module-worker-import";' +
      'if (typeof postMessage === "function")' +
      ' postMessage("cross-module-ran:" + location.href);' +
      'globalThis.onconnect = (e) => {' +
      ' const port = e.ports[0]; port.start();' +
      ' port.postMessage("cross-shared-ran:" + location.href); };',
    { 'content-type': 'text/javascript' }
  );
}

/* A page whose own script navigates child frames by their
 * location - assign, href, the location itself, the document's
 * location, a descriptor setter, frames[] - to data:, http and
 * blob: documents naming cross-origin loads (NEW-T75). */
export function handleChildLocationPage(res, origin) {
  const other = otherOrigin(origin);
  send(
    res,
    200,
    page(
      'Child Location Probe',
      '<h1>Child Location Probe</h1><script>' +
        'const other = ' + JSON.stringify(other) + ';' +
        'const dataDoc = (label) => "data:text/html," +' +
        ' encodeURIComponent(\'<img src="\' + other +' +
        ' \'/compat-headers?case=\' + label + \'">\');' +
        'const mk = () => { const f = document.createElement("iframe");' +
        ' document.body.appendChild(f); return f; };' +
        'mk().contentWindow.location.assign(dataDoc("child-loc-assign"));' +
        'mk().contentWindow.location.href = dataDoc("child-loc-href");' +
        'mk().contentWindow.location = dataDoc("child-loc-set");' +
        'mk().contentDocument.location.href = dataDoc("child-doc-loc");' +
        'const fd = mk();' +
        'Object.getOwnPropertyDescriptor(fd.contentWindow, "location")' +
        ' .set.call(fd.contentWindow, dataDoc("child-loc-desc"));' +
        'mk();' +
        'frames[frames.length - 1].location.assign(' +
        ' dataDoc("child-frames-loc"));' +
        'mk().contentWindow.location.assign(other + "/p3");' +
        'const fb = mk();' +
        'try { fb.contentWindow.location.href =' +
        ' URL.createObjectURL(' +
        ' new Blob([\'<img src="\' + other +' +
        ' \'/compat-headers?case=child-blob-loc">\'],' +
        ' { type: "text/html" })); } catch (e) {}' +
        '<' + '/script>'
    )
  );
}

/* A paint worklet module importing a same-origin module by a
 * relative specifier (NEW-T77). */
export function handlePaintWorkletRel(res) {
  send(
    res,
    200,
    'import "./compat-headers?case=script-wl-rel";' +
      'registerPaint("yoroxy-rel", class { paint() {} });',
    { 'content-type': 'text/javascript' }
  );
}

/* A module importing the other origin, for a worklet entry to
 * import in turn (NEW-T77). */
export function handleNestedImportModule(res, origin) {
  send(
    res,
    200,
    'import "' + otherOrigin(origin) +
      '/compat-headers?case=script-wl-nested-inner";' +
      'export const nested = true;',
    { 'content-type': 'text/javascript' }
  );
}
