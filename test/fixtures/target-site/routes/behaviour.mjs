/*
 * Pages for proxied-page behaviour coverage: delayed meta refresh, fragment
 * navigation, the window.open() handle facade, window.open targets, SVG and
 * rel=noopener links, nested-frame window.close(), and repeated pushState.
 * Scripts here run as the page's own scripts, through Scramjet's rewriting.
 */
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
            out.focusCtorIsPageFunction = !!(w.focus && w.focus.constructor === Function);
            try {
              out.assignCtorIsPageFunction = w.location.assign.constructor === Function;
            } catch (e) {
              out.assignCtorThrew = true;
            }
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
