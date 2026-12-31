/*
 * Proxied-page behaviour coverage, part 5 (the spec
 * is split across files so each fits the runner's
 * per-file budget):
 *   NEW-T67  an Attr node's textContent and a script / style
 *            element's child Text node's textContent are
 *            rewritten as the attribute and element paths are;
 *            a javascript: address in every entry point (link,
 *            area, form, submitter, nested location)
 *            runs rewritten however the scheme is written,
 *            an iframe src in that form standing taken off
 *            and running nothing (NEW-T88 judges its routes);
 *            a canvas 2D filter url() loads through the proxy
 *            and reads back in real form, fragment / data: /
 *            blob: / relative forms included, in a worker too.
 *            No case reaches the fixture origin directly.
 *   NEW-T68  a fencedframe src stands taken off, as an embed
 *            src does, through markup, setAttribute and its
 *            kin, the src property, insertAdjacentHTML,
 *            DOMParser, a template clone, setHTML / parseHTML,
 *            an open shadow tree and execCommand insertHTML,
 *            and a pasted fencedframe comes off whole; the
 *            page reads its own address back. A
 *            FencedFrameConfig, or a config value naming the
 *            real address, loads nothing directly. A SpeechGrammar
 *            address stands proxied and reads back real, and
 *            the contact picker stands removed while
 *            navigator.vibrate stands removed.
 *   NEW-T69  a CSSUnparsedValue whose load address a variable
 *            reference splits - an image-set() or url() string
 *            fragment, a fallback string, a lone custom-property
 *            string - is refused instead of loading the real
 *            address, while a variable reference standing as
 *            the image itself, a balanced fragment beside one
 *            and a string split outside a load position stand
 *            and load through the proxy; an xml-stylesheet
 *            instruction naming an XSLT type is taken off an
 *            XML document, a DOMParser tree and a malformed
 *            document alike, the CSS instruction beside it
 *            standing rewritten; EyeDropper and ariaNotify
 *            stand removed, while mediaCapabilities and
 *            WebGPU answer natively, fingerprint surface not
 *            being spoofed.
 *   NEW-T70  a WAAPI getKeyframes readback, a worklet
 *            addModule failure and a ReportingObserver report
 *            name the real address, never the proxied form
 *            the browser holds; a layout or animation worklet
 *            import naming the real address, where the browser
 *            exposes one, loads nothing directly.
 *   NEW-T71  an Integrity-Policy header does not stop the
 *            inject scripts or the page's own scripts;
 *            XMLSerializer names the real address and no
 *            stash, for an element, the document and parsed
 *            or created documents alike, loading nothing;
 *            an invalid referrer policy (meta or header)
 *            rides in no rewritten query, a valid or legacy
 *            one standing in canonical form; a dynamic
 *            import failure names the real address.
 *   NEW-T72  a meta Content-Security-Policy, in the served
 *            markup or built by script and placed in the head
 *            by any attribute or insertion route, does not
 *            bind the proxied document under an enforced CSP:
 *            a following inline script runs and an image
 *            loads. A padded value, an SVG meta and the same
 *            attribute on another element stand as written.
 *   NEW-T73  an XMLHttpRequest document - responseXML, and
 *            response under responseType 'document' - is
 *            rewritten on the parsed tree as a DOMParser XML
 *            document is, once: a node imported or adopted
 *            from an XHTML or SVG answer loads through the
 *            proxy and reads back real, a re-access scrubs
 *            nothing a second time, and a null document
 *            stands null and a text answer refuses
 *            responseXML as the browser does.
 *   NEW-T74  performance entry subclasses name the real
 *            address: an element timing and a largest
 *            contentful paint entry's url, a long task
 *            attribution's containerSrc and judged
 *            containerName, and a long animation frame
 *            script's sourceURL / invoker, through an
 *            observer (buffered and takeRecords) and
 *            getEntries alike, toJSON included, the native
 *            entry itself handed over. An applet code /
 *            object and an applet or object load-named
 *            param value, a
 *            menuitem icon, a math altimg, a link profile,
 *            an img vrml, a datasrc,
 *            an inert portal / webview / browser / layer /
 *            ilayer src, a webview preload and an
 *            msapplication whole-address meta stand proxied
 *            raw and read back real. canShare stands for a title alone and
 *            refuses an empty dictionary. The Bluetooth
 *            availability and immersive XR support checks
 *            prompt as their request APIs do and a denial
 *            answers false, an inline XR check unprompted.
 *   NEW-T121 a SpeechRecognition start stands until its own
 *            end event: a second start while it runs throws
 *            InvalidStateError synchronously with no second
 *            prompt, a synthetic end frees nothing, and a
 *            start(track) hands the track to the native call.
 *   NEW-T75  a data: document in an iframe or frame - static
 *            markup, base64, XHTML, a frameset frame, and a
 *            child frame navigated by its location in every
 *            form - loads its cross-origin image and fetch
 *            through the proxy under an opaque origin, and
 *            the permission and device gates stand in it as
 *            in any proxied document. No case reaches the
 *            fixture origin directly.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureServers } from '../support/ensure-servers.mjs';
import {
  launchBrowserStrictCsp,
  withBrowser,
} from '../support/browser.mjs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  guardPageErrors,
  openShell,
  typeAddress,
  withShellTest,
} from '../support/shell.mjs';
import {
  assertNoDirect,
  atUrl,
  focusEditorEnd,
  makeEditor,
  rawAttrEntries,
  watchDirect,
} from '../support/proxy-behaviour.mjs';
import {
  FAKE_MEDIA,
  decide,
  expectApi,
  promptVisible,
} from '../support/permission-dialog.mjs';
import { pollUntil } from '../support/stable.mjs';

describe('proxied-page behaviour', () => {
  it('NEW-T67: Attr and Text textContent, javascript: URLs and canvas filter stay rewritten', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T67', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));

          /* ---- Attr node textContent ---- */
          const img = document.createElement('img');
          img.setAttribute('src', '/probe.png');
          document.body.append(img);
          const srcAttr = img.getAttributeNode('src');
          srcAttr.textContent = fixture + '/attr-img.png';
          res.attrIdentity = img.getAttributeNode('src') === srcAttr;
          res.attrReadback = srcAttr.textContent;
          res.attrValue = srcAttr.value;
          res.imgSrc = img.getAttribute('src');
          await wait(400);

          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.setAttribute('href', '/probe.css');
          document.head.append(link);
          link.getAttributeNode('href').textContent =
            fixture + '/attr-link.css';
          res.linkReadback = link.getAttributeNode('href').textContent;
          link.imageSrcset = fixture + '/attr-imagesrcset.png 1x';
          res.imageSrcsetReadback = link.getAttribute('imagesrcset');
          await wait(300);

          const frameEl = document.createElement('iframe');
          frameEl.setAttribute('src', '/');
          document.body.append(frameEl);
          frameEl.getAttributeNode('src').textContent =
            fixture + '/?attr-frame=1';
          res.frameReadback =
            frameEl.getAttributeNode('src').textContent;
          await wait(600);
          frameEl.remove();

          const video = document.createElement('video');
          video.setAttribute('poster', '/probe.png');
          document.body.append(video);
          video.getAttributeNode('poster').textContent =
            fixture + '/attr-poster.png';
          res.posterReadback =
            video.getAttributeNode('poster').textContent;

          const input = document.createElement('input');
          input.type = 'image';
          input.setAttribute('src', '/probe.png');
          document.body.append(input);
          input.getAttributeNode('src').textContent =
            fixture + '/attr-input.png';
          res.inputReadback = input.getAttributeNode('src').textContent;
          await wait(400);

          const anchor = document.createElement('a');
          anchor.setAttribute('href', '/');
          anchor.textContent = 'attr anchor';
          document.body.append(anchor);
          anchor.getAttributeNode('href').textContent =
            fixture + '/?attr-anchor=1';
          res.anchorReadback =
            anchor.getAttributeNode('href').textContent;

          const button = document.createElement('button');
          button.textContent = 'attr handler';
          button.setAttribute('onclick', 'void(0)');
          document.body.append(button);
          button.getAttributeNode('onclick').textContent =
            'window.__attrHandlerTop = (top === window);' +
            'imp' + 'ort("' + fixture + '/attr-handler.js")' +
            '.catch(() => {});';
          const styled = document.createElement('div');
          styled.setAttribute('style', 'color: red');
          document.body.append(styled);
          styled.getAttributeNode('style').textContent =
            'background-image: url(' + fixture + '/attr-style.png)';
          res.styleAttrReadback =
            styled.getAttributeNode('style').textContent;

          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          const use = document.createElementNS(
            'http://www.w3.org/2000/svg', 'use');
          use.setAttribute('href', '/probe.svg#x');
          svg.append(use);
          document.body.append(svg);
          use.getAttributeNode('href').textContent =
            fixture + '/attr-use.svg#x';
          res.useReadback = use.getAttributeNode('href').textContent;
          await wait(400);

          res.handlerReadback =
            button.getAttributeNode('onclick').textContent;
          button.click();
          await wait(400);
          res.attrHandlerTop = window.__attrHandlerTop;

          /* A detached Attr keeps its value, and attaching it
           * rewrites as setAttributeNode does. */
          const detached = document.createAttribute('src');
          detached.textContent = fixture + '/attr-detached.png';
          res.detached = {
            textContent: detached.textContent,
            value: detached.value,
            nodeValue: detached.nodeValue,
          };
          const img2 = document.createElement('img');
          document.body.append(img2);
          img2.setAttributeNode(detached);
          res.detachedAttached = img2.getAttribute('src');
          await wait(400);

          /* ---- script / style child Text textContent ---- */
          const script = document.createElement('script');
          const scriptText = document.createTextNode('');
          script.append(scriptText);
          scriptText.textContent =
            'window.__textScriptTop = (top === window);' +
            'imp' + 'ort("' + fixture + '/text-script.js")' +
            '.catch(() => {});';
          res.scriptTextIdentity = script.firstChild === scriptText;
          res.scriptReadback = script.textContent;
          res.scriptTextReadback = scriptText.textContent;
          document.body.append(script);
          await wait(500);
          res.textScriptTop = window.__textScriptTop;

          const style = document.createElement('style');
          const styleText = document.createTextNode('');
          style.append(styleText);
          document.head.append(style);
          styleText.textContent =
            '@imp' + 'ort "' + fixture + '/text-style.css";';
          res.styleTextIdentity = style.firstChild === styleText;
          res.styleReadback = style.textContent;
          res.styleTextReadback = styleText.textContent;
          await wait(500);

          const json = document.createElement('script');
          json.type = 'importmap';
          const jsonText = document.createTextNode('{}');
          json.append(jsonText);
          document.body.append(json);
          jsonText.textContent = JSON.stringify({
            imports: { x: fixture + '/text-json.js' },
          });
          res.jsonReadback = json.textContent;
          await wait(200);

          /* Plain-text nodes stand as written. */
          const template = document.createElement('template');
          template.textContent = fixture + '/in-template';
          const textarea = document.createElement('textarea');
          textarea.textContent = fixture + '/in-textarea';
          const title = document.createElement('title');
          title.textContent = fixture + '/in-title';
          const noscript = document.createElement('noscript');
          noscript.textContent = fixture + '/in-noscript';
          const comment = document.createComment('');
          comment.textContent = fixture + '/in-comment';
          res.plain = {
            template: template.textContent,
            textarea: textarea.textContent,
            title: title.textContent,
            noscript: noscript.textContent,
            comment: comment.textContent,
          };

          /* ---- javascript: addresses ---- */
          const jsCode = (name) =>
            'window.__' + name + 'Top = (top === window);' +
            'imp' + 'ort("' + fixture + '/js-' + name + '.js")' +
            '.catch(() => {});void(0)';
          const holder = document.createElement('div');
          holder.innerHTML =
            '<a id="js-markup" href="  JaVaScRiPt:' +
            jsCode('markup').replace(/"/g, '&quot;') + '">m</a>';
          document.body.append(holder);
          holder.querySelector('#js-markup').click();
          await wait(400);
          res.jsMarkupTop = window.__markupTop;

          const dyn = document.createElement('a');
          dyn.textContent = 'dyn';
          document.body.append(dyn);
          dyn.href = '\tjava\nscript:' +
            jsCode('dynamic').replace('imp' + 'ort', '%69mport');
          res.jsDynamicReadback = dyn.getAttribute('href');
          dyn.click();
          await wait(400);
          res.jsDynamicTop = window.__dynamicTop;

          const area = document.createElement('area');
          area.href = 'JAVASCRIPT:' + jsCode('area');
          document.body.append(area);
          area.click();
          await wait(400);
          res.jsAreaTop = window.__areaTop;

          const form = document.createElement('form');
          form.action = ' javascript:' + jsCode('form');
          const submit = document.createElement('button');
          submit.textContent = 'go';
          form.append(submit);
          document.body.append(form);
          submit.click();
          await wait(400);
          res.jsFormTop = window.__formTop;

          const form2 = document.createElement('form');
          form2.action = '/';
          const submit2 = document.createElement('button');
          submit2.textContent = 'go2';
          submit2.formAction = 'JaVaScRiPt:' + jsCode('submitter');
          form2.append(submit2);
          document.body.append(form2);
          submit2.click();
          await wait(400);
          res.jsSubmitterTop = window.__submitterTop;

          const jsFrame = document.createElement('iframe');
          jsFrame.src = '/';
          document.body.append(jsFrame);
          await wait(800);
          jsFrame.src = ' javascript:' +
            'window.__jsFrameRan = (top === parent);' +
            'imp' + 'ort("' + fixture + '/js-iframe.js")' +
            '.catch(() => {});"<h1>jsdoc</h1>"';
          await wait(600);
          res.jsFrameDoc = jsFrame.contentDocument &&
            jsFrame.contentDocument.body &&
            jsFrame.contentDocument.body.textContent;
          res.jsFrameAttr = jsFrame.getAttribute('src');
          jsFrame.remove();

          const locFrame = document.createElement('iframe');
          locFrame.id = 'js-location-frame';
          locFrame.src = '/';
          document.body.append(locFrame);
          await wait(800);
          /* Through a page script, as a site sets it: this
           * evaluate function itself stands outside the page
           * rewriting. */
          const locScript = document.createElement('script');
          locScript.textContent =
            'document.getElementById("js-location-frame")' +
            '.contentWindow.location.href = ' +
            JSON.stringify(
              'JaVaScRiPt:window.__locTopHref = top.location.href;' +
              'imp' + 'ort("' + fixture + '/js-location.js")' +
              '.catch(() => {});void(0)') + ';';
          document.body.append(locScript);
          await wait(400);
          res.jsLocationTop = locFrame.contentWindow.__locTopHref;
          locFrame.remove();

          /* ---- canvas filter ---- */
          const canvas = document.createElement('canvas');
          canvas.width = 10;
          canvas.height = 10;
          document.body.append(canvas);
          const ctx = canvas.getContext('2d');
          ctx.filter = 'url(' + fixture + '/canvas-filter.svg)';
          res.canvasReadback = ctx.filter;
          ctx.fillRect(0, 0, 10, 10);
          await wait(500);

          ctx.filter = 'url(/canvas-relative.svg)';
          res.canvasRelative = ctx.filter;
          ctx.fillRect(0, 0, 10, 10);
          await wait(500);

          ctx.filter = 'url(#canvas-frag)';
          res.canvasFragment = ctx.filter;
          ctx.filter = 'blur(2px)';
          res.canvasBlur = ctx.filter;
          ctx.filter = 'url("data:image/svg+xml,' +
            encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg">' +
              '<filter id="f"/></svg>') + '#f")';
          res.canvasData = ctx.filter;
          ctx.fillRect(0, 0, 10, 10);
          const blobUrl = URL.createObjectURL(new Blob(
            ['<svg xmlns="http://www.w3.org/2000/svg">' +
             '<filter id="f"/></svg>'],
            { type: 'image/svg+xml' }));
          ctx.filter = 'url("' + blobUrl + '#f")';
          res.canvasBlob = ctx.filter;
          res.blobUrl = blobUrl;
          ctx.fillRect(0, 0, 10, 10);
          await wait(500);

          const off = new OffscreenCanvas(10, 10);
          const octx = off.getContext('2d');
          octx.filter = 'url(' + fixture + '/canvas-offscreen.svg)';
          res.offscreenReadback = octx.filter;
          octx.fillRect(0, 0, 10, 10);
          await wait(500);

          res.workerCanvas = await new Promise((resolve) => {
            const code =
              'const c = new OffscreenCanvas(10, 10);' +
              'const x = c.getContext("2d");' +
              'x.filter = "url(' + fixture + '/canvas-worker.svg)";' +
              'const readback = x.filter;' +
              'x.fillRect(0, 0, 10, 10);' +
              'setTimeout(() => postMessage(readback), 400);';
            const worker = new Worker(URL.createObjectURL(
              new Blob([code], { type: 'text/javascript' })));
            const timer = setTimeout(
              () => resolve('timeout'), 10000);
            worker.onmessage = (event) => {
              clearTimeout(timer);
              resolve(event.data);
            };
            worker.onerror = (event) => {
              clearTimeout(timer);
              resolve('err:' + event.message);
            };
          });
          await wait(500);

          /* Escaped CSS forms, as the browser parses them. */
          ctx.filter = 'url(\\68 ' +
            fixture.slice(1) + '/canvas-escaped.svg)';
          res.canvasEscaped = ctx.filter;
          ctx.fillRect(0, 0, 10, 10);
          ctx.filter = '\\75 rl(' + fixture +
            '/canvas-escaped-fn.svg)';
          res.canvasEscapedFn = ctx.filter;
          ctx.fillRect(0, 0, 10, 10);
          const escStyle = document.createElement('style');
          escStyle.textContent =
            '@\\69 mport "' + fixture + '/style-escaped-import.css";' +
            '.esc { background-image: ' +
            '\\75 rl(' + fixture + '/style-escaped.png); }' +
            '.esc2 { background-image: \\69 mage-set("' +
            fixture + '/style-escaped-set.png" 1x); }';
          document.head.append(escStyle);
          const escDiv = document.createElement('div');
          escDiv.className = 'esc';
          document.body.append(escDiv);
          const escDiv2 = document.createElement('div');
          escDiv2.className = 'esc2';
          document.body.append(escDiv2);
          await wait(500);
          return res;
        }, fixtureBase);

        assert.deepEqual(direct, [],
          'no direct request to the fixture origin: ' +
            JSON.stringify(direct));
        assert.equal(out.attrIdentity, true, 'Attr identity kept');
        assert.equal(out.attrReadback, fixtureBase + '/attr-img.png');
        assert.equal(out.attrValue, fixtureBase + '/attr-img.png');
        assert.equal(out.imgSrc, fixtureBase + '/attr-img.png');
        assert.equal(out.linkReadback, fixtureBase + '/attr-link.css');
        assert.equal(out.imageSrcsetReadback,
          fixtureBase + '/attr-imagesrcset.png 1x');
        assert.equal(out.frameReadback,
          fixtureBase + '/?attr-frame=1');
        assert.equal(out.posterReadback,
          fixtureBase + '/attr-poster.png');
        assert.equal(out.inputReadback,
          fixtureBase + '/attr-input.png');
        assert.equal(out.anchorReadback,
          fixtureBase + '/?attr-anchor=1');
        assert.ok(out.styleAttrReadback.includes(
          fixtureBase + '/attr-style.png'),
          'style Attr readback: ' + out.styleAttrReadback);
        assert.equal(out.useReadback,
          fixtureBase + '/attr-use.svg#x');
        assert.ok(out.handlerReadback.includes(
          fixtureBase + '/attr-handler.js'),
          'handler readback: ' + out.handlerReadback);
        assert.equal(out.attrHandlerTop, true,
          'handler ran rewritten');
        assert.equal(out.detached.textContent,
          fixtureBase + '/attr-detached.png');
        assert.equal(out.detached.value,
          fixtureBase + '/attr-detached.png');
        assert.equal(out.detached.nodeValue,
          fixtureBase + '/attr-detached.png');
        assert.equal(out.detachedAttached,
          fixtureBase + '/attr-detached.png');

        assert.equal(out.scriptTextIdentity, true,
          'script Text identity kept');
        assert.ok(out.scriptReadback.includes(
          fixtureBase + '/text-script.js'),
          'script readback: ' + out.scriptReadback);
        assert.ok(out.scriptTextReadback.includes(
          fixtureBase + '/text-script.js'),
          'script Text readback: ' + out.scriptTextReadback);
        assert.equal(out.textScriptTop, true,
          'script Text ran rewritten');
        assert.equal(out.styleTextIdentity, true,
          'style Text identity kept');
        assert.ok(out.styleReadback.includes(
          fixtureBase + '/text-style.css'),
          'style readback: ' + out.styleReadback);
        assert.ok(out.styleTextReadback.includes(
          fixtureBase + '/text-style.css'),
          'style Text readback: ' + out.styleTextReadback);
        assert.ok(out.jsonReadback.includes(
          fixtureBase + '/text-json.js'),
          'json readback: ' + out.jsonReadback);
        assert.equal(out.plain.template,
          fixtureBase + '/in-template');
        assert.equal(out.plain.textarea,
          fixtureBase + '/in-textarea');
        assert.equal(out.plain.title, fixtureBase + '/in-title');
        assert.equal(out.plain.noscript,
          fixtureBase + '/in-noscript');
        assert.equal(out.plain.comment,
          fixtureBase + '/in-comment');

        assert.equal(out.jsMarkupTop, true, 'markup javascript:');
        assert.equal(out.jsDynamicTop, true, 'dynamic javascript:');
        assert.equal(out.jsAreaTop, true, 'area javascript:');
        assert.equal(out.jsFormTop, true, 'form javascript:');
        assert.equal(out.jsSubmitterTop, true,
          'submitter javascript:');
        assert.ok(!String(out.jsFrameDoc).includes('jsdoc'),
          'an iframe javascript: src replaces no document: ' +
            out.jsFrameDoc);
        assert.ok(String(out.jsFrameAttr)
          .startsWith(' javascript:'),
          'the iframe javascript: address reads back as ' +
          'written: ' + out.jsFrameAttr);
        assert.ok(String(out.jsLocationTop).startsWith(fixtureBase),
          'nested location javascript: top names the site, not ' +
            'the shell: ' + out.jsLocationTop);

        const canvasReal = (value, path) => {
          assert.ok(typeof value === 'string' &&
            value.includes(fixtureBase + path),
            'canvas readback ' + path + ': ' + value);
          assert.ok(!value.includes('/sj/'),
            'canvas readback names no proxied address: ' + value);
        };
        canvasReal(out.canvasReadback, '/canvas-filter.svg');
        canvasReal(out.canvasRelative, '/canvas-relative.svg');
        assert.ok(out.canvasFragment.includes('#canvas-frag'),
          'fragment filter stands: ' + out.canvasFragment);
        assert.ok(!out.canvasFragment.includes('/sj/'),
          'fragment filter not proxied: ' + out.canvasFragment);
        assert.equal(out.canvasBlur, 'blur(2px)');
        assert.ok(out.canvasData.includes('data:image/svg+xml'),
          'data filter stands: ' + out.canvasData);
        assert.ok(out.canvasBlob.includes(out.blobUrl),
          'blob filter readback: ' + out.canvasBlob +
            ' vs ' + out.blobUrl);
        canvasReal(out.offscreenReadback, '/canvas-offscreen.svg');
        canvasReal(out.workerCanvas, '/canvas-worker.svg');
        canvasReal(out.canvasEscaped, '/canvas-escaped.svg');
        canvasReal(out.canvasEscapedFn, '/canvas-escaped-fn.svg');
      });
    });
  });
  it('NEW-T68: fencedframe and SpeechGrammar addresses stand proxied or taken off, never plain', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { appBase, fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T68', page, async () => {
          await context.grantPermissions(
            ['clipboard-read', 'clipboard-write'], { origin: appBase });
          const frame = await activeFrame(page);
          const direct = watchDirect(page, fixtureBase);
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const read = (el) => el
              ? { attr: el.getAttribute('src'), prop: el.src }
              : null;

            const holder = document.createElement('div');
            document.body.append(holder);
            holder.innerHTML =
              '<fencedframe id="ff-markup" src="' + fixture +
              '/ff-markup"></fencedframe>';
            res.markup = read(holder.querySelector('#ff-markup'));

            const el = document.createElement('fencedframe');
            el.id = 'ff-setattr';
            document.body.append(el);
            res.initialProp = el.src;
            el.setAttribute('src', fixture + '/ff-setattr');
            res.setAttr = read(el);
            el.setAttributeNS(null, 'src', fixture + '/ff-ns');
            res.setAttrNS = read(el);
            el.src = '/ff-relative';
            res.propRelative = read(el);
            el.src = fixture + '/ff-prop';
            res.propAbs = read(el);
            el.removeAttribute('src');
            res.removed = read(el);
            el.setAttribute('src', fixture + '/ff-final');
            res.final = read(el);

            const attrNodeEl = document.createElement('fencedframe');
            attrNodeEl.id = 'ff-attrnode';
            document.body.append(attrNodeEl);
            const attr = document.createAttribute('src');
            attr.value = fixture + '/ff-attrnode';
            attrNodeEl.setAttributeNode(attr);
            res.attrNode = read(attrNodeEl);

            holder.insertAdjacentHTML('beforeend',
              '<fencedframe id="ff-adjacent" src="' + fixture +
              '/ff-adjacent"></fencedframe>');
            res.adjacent = read(holder.querySelector('#ff-adjacent'));

            const parsedDoc = new DOMParser().parseFromString(
              '<fencedframe id="ff-parsed" src="' + fixture +
              '/ff-parsed"></fencedframe>', 'text/html');
            res.parsed = read(parsedDoc.querySelector('#ff-parsed'));
            const xDoc = new DOMParser().parseFromString(
              '<html xmlns="http://www.w3.org/1999/xhtml"><body>' +
              '<fencedframe id="ff-xparsed" src="' + fixture +
              '/ff-xparsed"/></body></html>',
              'application/xhtml+xml');
            res.xParsed = read(xDoc.querySelector('#ff-xparsed'));

            const tpl = document.createElement('template');
            tpl.innerHTML =
              '<fencedframe id="ff-template" src="' + fixture +
              '/ff-template"></fencedframe>';
            const clone = tpl.content.firstElementChild
              .cloneNode(true);
            document.body.append(clone);
            res.template = read(clone);

            const setHtmlHolder = document.createElement('div');
            document.body.append(setHtmlHolder);
            if (setHtmlHolder.setHTML) {
              setHtmlHolder.setHTML(
                '<fencedframe id="ff-sethtml" src="' + fixture +
                '/ff-sethtml"></fencedframe>');
              res.setHtml =
                read(setHtmlHolder.querySelector('#ff-sethtml'));
            }
            if (Document.parseHTML) {
              const doc = Document.parseHTML(
                '<fencedframe id="ff-parsehtml" src="' + fixture +
                '/ff-parsehtml"></fencedframe>');
              res.parseHtml = read(doc.querySelector('#ff-parsehtml'));
            }

            const host = document.createElement('div');
            document.body.append(host);
            const root = host.attachShadow({ mode: 'open' });
            root.innerHTML =
              '<fencedframe id="ff-shadow" src="' + fixture +
              '/ff-shadow"></fencedframe>';
            res.shadow = read(root.querySelector('#ff-shadow'));

            const ed = document.createElement('div');
            ed.id = 'ff-editor';
            ed.contentEditable = 'true';
            ed.textContent = 'start ';
            document.body.append(ed);
            ed.focus();
            const sel = getSelection();
            sel.selectAllChildren(ed);
            sel.collapseToEnd();
            document.execCommand('insertHTML', false,
              '<fencedframe id="ff-exec" src="' + fixture +
              '/ff-exec"></fencedframe>');
            res.exec = read(ed.querySelector('#ff-exec'));

            const grammar = {};
            const list = new SpeechGrammarList();
            list.addFromUri(fixture + '/grammar.xml?x=1', 2);
            grammar.abs = {
              src: list.item(0).src,
              indexed: list[0].src,
              weight: list.item(0).weight,
            };
            const relList = new SpeechGrammarList();
            relList.addFromUri('/grammar-rel.xml');
            grammar.rel = relList.item(0).src;
            const strList = new SpeechGrammarList();
            strList.addFromString('#JSGF V1.0;');
            grammar.str = strList.item(0).src;
            const directGrammar = new SpeechGrammar();
            directGrammar.src = fixture + '/grammar-direct.xml';
            grammar.direct = directGrammar.src;
            directGrammar.src = '/grammar-direct-rel.xml';
            grammar.directRel = directGrammar.src;
            try {
              new SpeechGrammarList().addFromUri();
              grammar.noArg = 'no-throw';
            } catch (err) {
              grammar.noArg = err.name;
            }
            res.grammar = grammar;

            /* The config route to a fenced frame: constructing
             * a FencedFrameConfig naming the real address, and
             * assigning a plain config value naming it. Either
             * may stand refused (the constructor is illegal in
             * Chromium, the element and its config absent in
             * Firefox); what must not happen is a direct load,
             * which the direct watch below judges. */
            const ffConfig = document.createElement('fencedframe');
            ffConfig.id = 'ff-config';
            document.body.append(ffConfig);
            try {
              ffConfig.config = new FencedFrameConfig(
                fixture + '/ff-config-ctor');
              res.configCtor = 'assigned';
            } catch (err) {
              res.configCtor = err.name;
            }
            try {
              ffConfig.config = { url: fixture + '/ff-config-plain' };
              res.configPlain = 'assigned';
            } catch (err) {
              res.configPlain = err.name;
            }

            res.contacts = typeof navigator.contacts;
            res.contactManager = typeof window.ContactManager;
            res.vibrate = typeof navigator.vibrate;
            await wait(500);
            return res;
          }, fixtureBase);

          const real = (value, path) => {
            assert.deepEqual(value, {
              attr: fixtureBase + path,
              prop: fixtureBase + path,
            }, path + ': ' + JSON.stringify(value));
          };
          real(out.markup, '/ff-markup');
          assert.equal(out.initialProp, '',
            'a fencedframe with no src reads empty, as an embed does');
          real(out.setAttr, '/ff-setattr');
          real(out.setAttrNS, '/ff-ns');
          assert.deepEqual(out.propRelative, {
            attr: '/ff-relative',
            prop: fixtureBase + '/ff-relative',
          }, 'a relative src property reads back resolved: ' +
            JSON.stringify(out.propRelative));
          real(out.propAbs, '/ff-prop');
          assert.deepEqual(out.removed, { attr: null, prop: '' },
            'a removed src reads back empty: ' +
            JSON.stringify(out.removed));
          real(out.final, '/ff-final');
          real(out.attrNode, '/ff-attrnode');
          real(out.adjacent, '/ff-adjacent');
          real(out.parsed, '/ff-parsed');
          real(out.xParsed, '/ff-xparsed');
          real(out.template, '/ff-template');
          if (expectApi('Element.setHTML',
            out.setHtml !== undefined, ['chromium', 'firefox'])) {
            assert.equal(out.setHtml, null,
              'the sanitizer removes a fencedframe in setHTML');
          }
          if (expectApi('Document.parseHTML',
            out.parseHtml !== undefined, ['chromium', 'firefox'])) {
            assert.equal(out.parseHtml, null,
              'the sanitizer removes a fencedframe in parseHTML');
          }
          real(out.shadow, '/ff-shadow');
          real(out.exec, '/ff-exec');

          assert.deepEqual(out.grammar.abs, {
            src: fixtureBase + '/grammar.xml?x=1',
            indexed: fixtureBase + '/grammar.xml?x=1',
            weight: 2,
          }, 'grammar addFromUri reads back real');
          assert.equal(out.grammar.rel,
            fixtureBase + '/grammar-rel.xml',
            'a relative grammar address resolves against the site');
          assert.ok(out.grammar.str.startsWith('data:'),
            'addFromString stands as a data: address: ' +
            out.grammar.str);
          assert.equal(out.grammar.direct,
            fixtureBase + '/grammar-direct.xml',
            'a SpeechGrammar src assignment reads back real');
          assert.equal(out.grammar.directRel,
            fixtureBase + '/grammar-direct-rel.xml',
            'a relative SpeechGrammar src resolves against the site');
          assert.equal(out.grammar.noArg, 'TypeError',
            'addFromUri with no argument still refuses');
          assert.ok(out.configCtor && out.configPlain,
            'the config attempts ran: ' +
            JSON.stringify([out.configCtor, out.configPlain]));
          assert.equal(out.contacts, 'undefined',
            'navigator.contacts stands removed');
          assert.equal(out.contactManager, 'undefined',
            'ContactManager stands removed');
          assert.equal(out.vibrate, 'undefined',
            'navigator.vibrate stands removed');

          // A pasted fencedframe comes off whole, as a pasted
          // embed does; the text beside it stands.
          await makeEditor(frame, 'ff-paste-ed', 'start ',
            '__ffPasteLog');
          await page.evaluate(async (fixture) => {
            const html = '<p>pasted</p>' +
              '<fencedframe id="ff-paste" src="' + fixture +
              '/ff-paste"></fencedframe>';
            await navigator.clipboard.write([new ClipboardItem({
              'text/html': new Blob([html], { type: 'text/html' }),
              'text/plain': new Blob(['pasted'],
                { type: 'text/plain' }),
            })]);
          }, fixtureBase);
          await focusEditorEnd(frame, 'ff-paste-ed');
          await page.keyboard.press('Control+v');
          const pasted = await pollUntil(
            () => frame.evaluate(() => {
              const ed = document.getElementById('ff-paste-ed');
              return {
                fencedframe: !!ed.querySelector('fencedframe'),
                text: ed.textContent,
              };
            }),
            (state) => state.text.includes('pasted') &&
              !state.fencedframe,
            { message: 'the pasted text stands, fencedframe off' });
          assert.equal(pasted.fencedframe, false,
            'a pasted fencedframe comes off: ' + pasted.text);
          assert.ok(pasted.text.includes('pasted'),
            'the pasted text stands: ' + pasted.text);

          // The raw attributes the browser holds: no fencedframe
          // stands with a src attribute at all, and none carries
          // the real address in plain form in any attribute.
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const fenced = raw.filter((item) =>
              item.attrs.id && item.attrs.id.startsWith('ff-'));
            assert.ok(fenced.length >= 8,
              'the fencedframes stand in the document: ' +
              fenced.length);
            for (const entry of fenced) {
              assert.equal(entry.attrs.src, undefined,
                entry.attrs.id + ' stands with no src attribute: ' +
                JSON.stringify(entry.attrs));
              for (const [name, value] of
                Object.entries(entry.attrs)) {
                assert.ok(!value.includes(fixtureBase),
                  entry.attrs.id + ' ' + name +
                  ' carries no plain real address: ' + value);
              }
            }
            assert.ok(!raw.some((item) =>
              item.attrs.id === 'ff-paste'),
              'the pasted fencedframe stands nowhere raw');
          }
          await assertNoDirect(direct, 600,
            'no fencedframe or grammar case reaches the fixture ' +
            'origin directly');
        });
      });
  });

  it('NEW-T69: split Typed OM addresses refused, XSLT instructions taken off, EyeDropper removed', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T69', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {
            eyeDropper: typeof window.EyeDropper,
            ariaNotifyElement: typeof Element.prototype.ariaNotify,
            ariaNotifyDocument: typeof Document.prototype.ariaNotify,
          };
          // Fingerprint surface is not spoofed (SECURITY.md):
          // mediaCapabilities answers as the browser answers,
          // and WebGPU stands where the browser has it - an
          // adapter or none, never a refusal of ours.
          try {
            const info = await navigator.mediaCapabilities
              .decodingInfo({
                type: 'file',
                video: {
                  contentType: 'video/mp4; codecs="avc1.640028"',
                  width: 1920, height: 1080,
                  bitrate: 5000000, framerate: 30,
                },
              });
            res.decodingInfo = [info.supported, info.smooth,
              info.powerEfficient].map((v) => typeof v).join(',');
          } catch (err) {
            res.decodingInfo = 'err:' + err.name;
          }
          res.gpu = typeof navigator.gpu;
          if (navigator.gpu) {
            try {
              const adapter = await navigator.gpu.requestAdapter();
              res.gpuAdapter = adapter === null ? 'null' : 'adapter';
            } catch (err) {
              res.gpuAdapter = 'err:' + err.name;
            }
          }
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const mk = () => {
            const el = document.createElement('div');
            el.style.cssText = 'width:10px;height:10px;';
            document.body.append(el);
            return el;
          };
          if (typeof CSSUnparsedValue === 'function' &&
              typeof CSSVariableReferenceValue === 'function') {
            const V = (name, fallback) =>
              new CSSVariableReferenceValue(name, fallback);
            const attempt = async (name, fn) => {
              try {
                const el = mk();
                fn(el);
                await wait(200);
                res[name] = 'bg=' +
                  getComputedStyle(el).backgroundImage;
              } catch (err) {
                res[name] = 'err:' + err.name;
              }
            };
            // An address a variable reference splits inside a
            // string: refused at construction, in an image-set()
            // and a url() alike, and on a custom property.
            await attempt('splitImageSet', (el) => {
              el.style.setProperty('--p', '1');
              el.attributeStyleMap.set('background-image',
                new CSSUnparsedValue([
                  'image-set("' + fixture +
                    '/icon.png?kw=t69-split&q=',
                  V('--p'), ' " 1x)']));
            });
            await attempt('splitUrl', (el) => {
              el.style.setProperty('--p', '1');
              el.attributeStyleMap.set('background-image',
                new CSSUnparsedValue([
                  'url("' + fixture + '/icon.png?kw=t69-url&q=',
                  V('--p'), '")']));
            });
            await attempt('splitCustom', (el) => {
              el.style.setProperty('--p', '1');
              el.attributeStyleMap.set('--bg',
                new CSSUnparsedValue([
                  'image-set("' + fixture +
                    '/icon.png?kw=t69-custom&q=',
                  V('--p'), ' " 1x)']));
              el.style.backgroundImage = 'var(--bg)';
            });
            // A fallback string standing as the image-set()
            // option: refused the same way.
            await attempt('fallbackString', (el) => {
              el.attributeStyleMap.set('background-image',
                new CSSUnparsedValue([
                  'image-set(',
                  V('--nope', new CSSUnparsedValue(
                    ['"' + fixture + '/icon.png?kw=t69-fb"'])),
                  ' 1x)']));
            });
            // A lone absolute-address string split by a
            // reference constructs, and is refused where it is
            // written to a custom property.
            await attempt('loneStringCustom', (el) => {
              const value = new CSSUnparsedValue([
                '"' + fixture + '/icon.png?kw=t69-lone',
                V('--p'), '"']);
              res.loneConstructed = 'ok';
              el.attributeStyleMap.set('--x', value);
            });
            // The reference standing as the image itself, its
            // definition a lone string rewritten where set:
            // stands, and reads back naming the real address.
            await attempt('legitImageSetVar', (el) => {
              el.style.setProperty('--p',
                '"' + fixture + '/icon.png?kw=t69-legit"');
              el.attributeStyleMap.set('background-image',
                new CSSUnparsedValue([
                  'image-set(', V('--p'), ' 1x)']));
            });
            // A balanced fragment naming an address beside a
            // reference: the fragment is rewritten, the whole
            // stands.
            await attempt('balancedBesideVar', (el) => {
              el.style.setProperty('--p',
                '"' + fixture + '/icon.png?kw=t69-balanced2"');
              el.attributeStyleMap.set('background-image',
                new CSSUnparsedValue([
                  'url(' + fixture +
                    '/icon.png?kw=t69-balanced), image-set(',
                  V('--p'), ' 1x)']));
            });
            // A string split by a reference outside a load
            // position stands as written.
            const content = mk();
            content.style.setProperty('--p', '"hello"');
            content.attributeStyleMap.set('--q',
              new CSSUnparsedValue(['"a ', V('--p'), ' b"']));
            res.contentSplit =
              content.style.getPropertyValue('--q');
            await wait(300);
          }
          // A DOMParser XML tree: the XSLT instruction comes
          // off, the CSS one stands with its href rewritten.
          const parsed = new DOMParser().parseFromString(
            '<?xml version="1.0"?>' +
            '<?xml-stylesheet type="text/xsl" href="' + fixture +
            '/probe.xsl?kw=t69-domparser"?>' +
            '<?xml-stylesheet type="text/css" href="' + fixture +
            '/probe.css?kw=t69-domparser-css"?>' +
            '<doc><title>x</title></doc>',
            'application/xml');
          res.parsedPis = [...parsed.childNodes]
            .filter((node) => node.nodeType === 7)
            .map((node) => node.target + ' ' + node.data);
          return res;
        }, fixtureBase);

        assert.equal(out.eyeDropper, 'undefined',
          'EyeDropper stands removed in a proxied page');
        assert.equal(out.ariaNotifyElement, 'undefined',
          'Element ariaNotify stands removed in a proxied page');
        assert.equal(out.ariaNotifyDocument, 'undefined',
          'Document ariaNotify stands removed in a proxied page');
        assert.equal(out.decodingInfo, 'boolean,boolean,boolean',
          'mediaCapabilities answers natively: ' + out.decodingInfo);
        if (out.gpu !== 'undefined') {
          assert.ok(out.gpuAdapter === 'null' ||
            out.gpuAdapter === 'adapter',
            'requestAdapter answers natively: ' + out.gpuAdapter);
        }
        if (out.splitImageSet !== undefined) {
          for (const name of ['splitImageSet', 'splitUrl',
            'splitCustom', 'fallbackString', 'loneStringCustom']) {
            assert.equal(out[name], 'err:TypeError',
              name + ' is refused: ' + out[name]);
          }
          assert.equal(out.loneConstructed, 'ok',
            'the lone split string constructs');
          assert.ok(out.legitImageSetVar.includes(
            fixtureBase + '/icon.png?kw=t69-legit'),
            'the reference as the image stands and reads back ' +
            'real: ' + out.legitImageSetVar);
          assert.ok(out.balancedBesideVar.includes(
            fixtureBase + '/icon.png?kw=t69-balanced') &&
            out.balancedBesideVar.includes(
              fixtureBase + '/icon.png?kw=t69-balanced2'),
            'a balanced fragment beside a reference stands: ' +
            out.balancedBesideVar);
          assert.ok(out.contentSplit.includes('var(--p)'),
            'a string split outside a load position stands: ' +
            out.contentSplit);
        }
        assert.equal(out.parsedPis.length, 1,
          'one instruction stands in the parsed tree: ' +
          JSON.stringify(out.parsedPis));
        assert.ok(out.parsedPis[0].includes('text/css') &&
          out.parsedPis[0].includes('/sj/') &&
          !out.parsedPis[0].includes(fixtureBase),
          'the CSS instruction stands rewritten: ' +
          out.parsedPis[0]);

        // The XML document at the top: both XSLT instructions
        // are off it, the CSS one stands, and nothing - the
        // stylesheet, its include or its document() - reaches
        // the fixture origin directly.
        await typeAddress(page, fixtureBase + '/xml-xslt-doc');
        await atUrl(page, fixtureBase + '/xml-xslt-doc');
        const xsltFrame = await activeFrame(page);
        await page.waitForTimeout(600);
        const xsltDoc = await xsltFrame.evaluate(() => ({
          contentType: document.contentType,
          pis: [...document.childNodes]
            .filter((node) => node.nodeType === 7)
            .map((node) => node.target + ' ' + node.data),
          text: document.documentElement.textContent,
        }));
        assert.equal(xsltDoc.contentType, 'application/xml');
        assert.ok(xsltDoc.text.includes('XML XSLT Doc'),
          'the document stands untransformed: ' + xsltDoc.text);
        assert.equal(xsltDoc.pis.length, 1,
          'one instruction stands on the document: ' +
          JSON.stringify(xsltDoc.pis));
        assert.ok(xsltDoc.pis[0].includes('text/css'),
          'the standing instruction is the CSS one: ' +
          xsltDoc.pis[0]);

        // The malformed document, answered by the markup
        // rewriter's XML mode: no XSLT fetch either.
        await typeAddress(page,
          fixtureBase + '/xml-xslt-malformed');
        await atUrl(page, fixtureBase + '/xml-xslt-malformed');
        await page.waitForTimeout(600);
        await assertNoDirect(direct, 600,
          'no Typed OM or XSLT case reaches the fixture origin ' +
          'directly');
      });
    });
  });

  it('NEW-T70: keyframes, worklet errors and reports name the real address', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T70', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (base) => {
          const res = {};
          const el = document.createElement('div');
          document.body.appendChild(el);
          const anim = el.animate(
            [{ backgroundImage: 'url(' + base + '/x.png)' },
             { backgroundImage: 'url(/y.png)' }],
            { duration: 1000 });
          res.keyframes = anim.effect.getKeyframes()
            .map((k) => k.backgroundImage);
          if (window.CSS && CSS.paintWorklet) {
            res.worklet = await CSS.paintWorklet
              .addModule(base + '/no-such-worklet.js')
              .then(() => 'resolved',
                (e) => e.name + ':' + e.message);
          }
          /* The layout and animation worklets stand absent in
           * Chromium and Firefox; the expectApi below states
           * that absence, so a browser exposing one fails
           * there and its import starts being judged here on
           * purpose, by the same readback and direct watch. */
          for (const [label, worklet] of [
            ['layoutWorklet', window.CSS && CSS.layoutWorklet],
            ['animationWorklet', window.CSS && CSS.animationWorklet],
          ]) {
            if (worklet) {
              res[label] = await worklet
                .addModule(base + '/no-such-' + label + '.js')
                .then(() => 'resolved',
                  (e) => e.name + ':' + e.message);
            }
          }
          if (typeof ReportingObserver === 'function') {
            const reports = [];
            const obs = new ReportingObserver((list) => {
              for (const r of list) {
                reports.push({ type: r.type, url: r.url });
              }
            }, { buffered: true });
            obs.observe();
            // A synchronous XHR is the deprecation a report
            // is raised for here; the request itself is the
            // fixture's echo, through the proxy.
            try {
              const x = new XMLHttpRequest();
              x.open('GET', '/compat-echo', false);
              x.send();
            } catch { /* the report is the point */ }
            await new Promise((r) => setTimeout(r, 500));
            res.reports = reports;
            res.records = obs.takeRecords()
              .map((r) => ({ type: r.type, url: r.url }));
            obs.disconnect();
          }
          return res;
        }, fixtureBase);
        assert.deepEqual(out.keyframes, [
          'url("' + fixtureBase + '/x.png")',
          'url("' + fixtureBase + '/y.png")',
        ], 'getKeyframes reads back in real form');
        if (expectApi('CSS.paintWorklet',
          out.worklet !== undefined, ['chromium'])) {
          assert.ok(
            out.worklet.includes(fixtureBase + '/no-such-worklet.js'),
            'the worklet failure names the real address: ' +
              out.worklet);
          assert.ok(!out.worklet.includes('/sj/'),
            'no proxied form in the worklet failure: ' +
              out.worklet);
        }
        for (const label of ['layoutWorklet', 'animationWorklet']) {
          if (expectApi('CSS.' + label,
            out[label] !== undefined, [])) {
            assert.ok(
              out[label].includes(
                fixtureBase + '/no-such-' + label + '.js'),
              'the ' + label + ' failure names the real address: ' +
                out[label]);
            assert.ok(!out[label].includes('/sj/'),
              'no proxied form in the ' + label + ' failure: ' +
                out[label]);
          }
        }
        await assertNoDirect(direct, 600,
          'no worklet import reaches the fixture origin directly');
        if (expectApi('ReportingObserver',
          out.reports !== undefined, ['chromium', 'firefox'])) {
          const all = [...out.reports, ...out.records];
          assert.ok(all.length > 0,
            'a deprecation report stands: ' +
              JSON.stringify(out));
          for (const report of all) {
            assert.ok(!report.url.includes('/sj/'),
              'no proxied form in a report url: ' + report.url);
            assert.ok(report.url.startsWith(fixtureBase),
              'the report names the real document: ' +
                report.url);
          }
        }
      });
    });
  });
  it('NEW-T71: integrity policy, XMLSerializer, referrer policy and import errors', async () => {
    await withShellTest({ loadPath: '/' }, async (page, env) => {
      const { fixtureBase, context } = env;
      await withFailureArtifacts('NEW-T71', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        let proxiedRequests = 0;
        page.on('request', (req) => {
          if (req.url().includes('/sj/')) proxiedRequests++;
        });

        /* ---- XMLSerializer ---- */
        const frame = await activeFrame(page);
        const xml = await frame.evaluate(async (base) => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const holder = document.createElement('div');
          holder.id = 't71-holder';
          holder.setAttribute('b', '2');
          holder.setAttribute('a', '1');
          holder.innerHTML =
            '<img id="t71-img" src="/rel.png">' +
            '<a id="t71-a" href="' + base + '/abs?x=1" ping="' +
              base + '/ping">t</a>' +
            '<iframe id="t71-if" sandbox="allow-scripts" ' +
              'src="/inner"></iframe>' +
            '<script id="t71-sc" nonce="n123">' +
              'window.__t71 = location.href;</' + 'script>' +
            '<style id="t71-st">a{background:url(/bg.png)}</' + 'style>' +
            '<svg><image id="t71-svg" xlink:href="/x.png" ' +
              'href="/y.png"></image></svg>' +
            '<math><mi href="/m">x</mi></math>' +
            '<form id="t71-form" action="/submit">' +
              '<input id="t71-in" type="image" src="/btn.png"></form>' +
            '<template id="t71-tpl"><img src="/tpl.png"></template>' +
            '<!-- t71 comment --><br>';
          document.body.append(holder);
          await wait(600);
          const S = new XMLSerializer();
          const res = {};
          res.holder = S.serializeToString(holder);
          res.img = S.serializeToString(
            document.getElementById('t71-img'));
          res.doc = S.serializeToString(document);
          const parsed = new DOMParser().parseFromString(
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<?xml-stylesheet type="text/css" href="' + base +
            '/parsed.css"?>' +
            '<doc><!--c--><![CDATA[a<b]]>' +
            '<img src="' + base + '/parsed.png"/>' +
            '<a href="/parsed-link">t</a><empty/></doc>',
            'application/xml');
          res.parsed = S.serializeToString(parsed);
          const created = document.implementation.createDocument(
            'http://www.w3.org/1999/xhtml', 'html', null);
          const cimg = created.createElement('img');
          cimg.setAttribute('src', base + '/created.png');
          created.documentElement.append(cimg);
          res.created = S.serializeToString(created);
          const createdHtml =
            document.implementation.createHTMLDocument('t71');
          const himg = createdHtml.createElement('img');
          himg.setAttribute('src', base + '/created-html.png');
          createdHtml.body.append(himg);
          res.createdHtml = S.serializeToString(createdHtml);
          const frag = document.createDocumentFragment();
          const fimg = document.createElement('img');
          fimg.setAttribute('src', '/frag.png');
          frag.append(fimg);
          res.frag = S.serializeToString(frag);
          const host = document.createElement('div');
          document.body.append(host);
          const shadow = host.attachShadow({ mode: 'open' });
          shadow.innerHTML = '<img src="/shadow.png">';
          res.shadow = S.serializeToString(shadow);
          res.attr = S.serializeToString(
            document.getElementById('t71-img')
              .getAttributeNode('src'));
          res.pi = S.serializeToString(parsed.childNodes[0]);
          res.scriptTextNode = S.serializeToString(
            document.getElementById('t71-sc').firstChild);
          res.styleTextNode = S.serializeToString(
            document.getElementById('t71-st').firstChild);
          for (const [name, arg] of
              [['nullArg', null], ['strArg', 'x']]) {
            try {
              res[name] = S.serializeToString(arg);
            } catch (err) {
              res[name] = err.name;
            }
          }
          try {
            res.noArg = S.serializeToString();
          } catch (err) {
            res.noArg = err.name;
          }
          try {
            res.badThis = S.serializeToString.call({}, holder);
          } catch (err) {
            res.badThis = err.name;
          }
          // A dynamic import failure, through a page script so
          // the rewritten import helper is the one that runs.
          const dyn = document.createElement('script');
          dyn.textContent =
            'window.__t71Dyn = (u) => imp' + 'ort(u);';
          document.body.append(dyn);
          await wait(200);
          try {
            await window.__t71Dyn('/no-such-module-t71.js');
            res.dynImport = 'resolved';
          } catch (err) {
            res.dynImport = err.name + ': ' + err.message;
          }
          return res;
        }, fixtureBase);

        for (const name of ['holder', 'img', 'doc', 'parsed',
            'created', 'createdHtml', 'frag', 'shadow', 'pi']) {
          assert.ok(!xml[name].includes('/sj/'),
            name + ' names no proxied address: ' + xml[name]);
          assert.ok(!xml[name].includes('scramjet-attr-'),
            name + ' carries no stash: ' + xml[name]);
        }
        assert.ok(xml.holder.includes('src="/rel.png"'),
          'the img names its address as written: ' + xml.holder);
        assert.ok(xml.holder.includes(
          'href="' + fixtureBase + '/abs?x=1"'),
          'the link names the real address: ' + xml.holder);
        assert.ok(xml.holder.includes(
          'ping="' + fixtureBase + '/ping"'),
          'the ping stands restored: ' + xml.holder);
        assert.ok(xml.holder.includes('sandbox="allow-scripts"'),
          'the sandbox stands restored: ' + xml.holder);
        assert.ok(xml.holder.includes('nonce="n123"'),
          'the nonce stands restored: ' + xml.holder);
        assert.ok(xml.holder.includes(
          'window.__t71 = location.href;'),
          'the script text stands as written: ' + xml.holder);
        assert.ok(xml.holder.includes(
          'url(' + fixtureBase + '/bg.png)'),
          'the style text names the real address: ' + xml.holder);
        assert.ok(xml.holder.includes('xlink:href="/x.png"') &&
          xml.holder.includes('href="/y.png"'),
          'the SVG image destinations stand: ' + xml.holder);
        assert.ok(xml.holder.includes('action="/submit"') &&
          xml.holder.includes('src="/btn.png"'),
          'the form and input destinations stand: ' + xml.holder);
        assert.ok(xml.holder.includes('src="/tpl.png"'),
          'the template content stands scrubbed: ' + xml.holder);
        assert.ok(xml.holder.includes('<!-- t71 comment -->'),
          'the comment stands: ' + xml.holder);
        assert.ok(xml.holder.indexOf(' b="2"') <
          xml.holder.indexOf(' a="1"'),
          'attribute order stands: ' + xml.holder);
        assert.ok(xml.img.endsWith('/>'),
          'the void element stands self-closed: ' + xml.img);
        assert.ok(xml.parsed.startsWith('<?xml version="1.0"'),
          'the XML declaration stands: ' + xml.parsed);
        assert.ok(xml.parsed.includes('<![CDATA[a<b]]>') &&
          xml.parsed.includes('<!--c-->') &&
          xml.parsed.includes('<empty/>'),
          'CDATA, comment and empty element stand: ' + xml.parsed);
        assert.ok(xml.parsed.includes(
          'src="' + fixtureBase + '/parsed.png"') &&
          xml.parsed.includes('href="/parsed-link"'),
          'the parsed destinations stand real: ' + xml.parsed);
        assert.ok(xml.pi.includes(
          'href="' + fixtureBase + '/parsed.css"'),
          'the stylesheet instruction names the real address: ' +
            xml.pi);
        assert.ok(xml.created.includes(
          'src="' + fixtureBase + '/created.png"'),
          'the created document stands real: ' + xml.created);
        assert.ok(xml.createdHtml.includes(
          'src="' + fixtureBase + '/created-html.png"'),
          'the created HTML document stands real: ' +
            xml.createdHtml);
        assert.equal(xml.scriptTextNode,
          'window.__t71 = location.href;',
          'a script text node stands as written');
        assert.ok(xml.styleTextNode.includes(
          'url(' + fixtureBase + '/bg.png)') &&
          !xml.styleTextNode.includes('/sj/'),
          'a style text node names the real address: ' +
            xml.styleTextNode);
        assert.equal(xml.attr, '/rel.png',
          'an Attr node serialises as its real value');
        assert.equal(xml.nullArg, 'TypeError');
        assert.equal(xml.strArg, 'TypeError');
        assert.equal(xml.noArg, 'TypeError');
        assert.equal(xml.badThis, 'TypeError');
        assert.ok(xml.dynImport.startsWith('TypeError: ') &&
          xml.dynImport.includes(
            fixtureBase + '/no-such-module-t71.js') &&
          !xml.dynImport.includes('/sj/'),
          'the import failure names the real address: ' +
            xml.dynImport);

        // Serialising the whole document again loads nothing:
        // no direct request, and no proxied one either.
        const before = proxiedRequests;
        await frame.evaluate(() => {
          new XMLSerializer().serializeToString(document);
        });
        await page.waitForTimeout(600);
        assert.equal(proxiedRequests, before,
          'serialising loads nothing through the proxy');
        await assertNoDirect(direct, 400,
          'no XMLSerializer case reaches the fixture directly');

        /* ---- Integrity-Policy ---- */
        await typeAddress(page, fixtureBase + '/integrity-policy-page');
        await atUrl(page, fixtureBase + '/integrity-policy-page');
        const ipFrame = await activeFrame(page);
        const ip = await ipFrame.evaluate(async () => ({
          inline: window.__ipInline || 0,
          external: window.__ipExternal || 0,
          controller: typeof window.$scramjetController,
          fetch: await window.__ipFetch,
          href: window.__ipHref,
          isolated: crossOriginIsolated,
          sab: typeof SharedArrayBuffer,
          sw: typeof navigator.serviceWorker,
        }));
        assert.equal(ip.inline, 1,
          'the inline script ran under Integrity-Policy');
        assert.equal(ip.external, 1,
          'the external script ran under Integrity-Policy');
        assert.notEqual(ip.controller, 'undefined',
          'the inject scripts ran under Integrity-Policy');
        assert.equal(ip.fetch, 'status:200',
          'a relative fetch resolves to the site: ' + ip.fetch);
        assert.equal(ip.href, fixtureBase + '/integrity-policy-page');
        assert.equal(ip.isolated, false,
          'Document-Isolation-Policy isolates nothing');
        assert.equal(ip.sab, 'undefined',
          'no SharedArrayBuffer under Document-Isolation-Policy');
        assert.notEqual(ip.sw, 'undefined',
          'navigator.serviceWorker stands under ' +
          'Document-Isolation-Policy');

        /* ---- Referrer policy ---- */
        const insertAndReadRaw = async (fr, id, setup) => {
          await fr.evaluate(({ id: elId, setup: code }) => {
            if (code) eval(code);
            const img = document.createElement('img');
            img.id = elId;
            img.src = '/icon.png?kw=' + elId;
            document.body.append(img);
            const a = document.createElement('a');
            a.id = elId + '-a';
            a.href = '/abs-' + elId;
            document.body.append(a);
          }, { id, setup });
          return pollUntil(
            async () => {
              const raw = await rawAttrEntries(page, context);
              if (!raw) return null;
              return raw.filter((item) =>
                item.attrs.id === id || item.attrs.id === id + '-a');
            },
            (entries) => entries === null ||
              (entries.length === 2 && entries.every((entry) => {
                const dest = entry.attrs.src || entry.attrs.href;
                return dest && dest.includes('/sj/');
              })),
            { message: 'the inserted destinations stand proxied raw' });
        };
        await typeAddress(page, fixtureBase + '/referrer-meta-page');
        await atUrl(page, fixtureBase + '/referrer-meta-page');
        const metaFrame = await activeFrame(page);
        let entries = await insertAndReadRaw(metaFrame, 't71-rfp-bad');
        if (entries) {
          assert.equal(entries.length, 2,
            'the inserted destinations stand raw');
          for (const entry of entries) {
            for (const value of Object.values(entry.attrs)) {
              assert.ok(!value.includes('t71-secret') &&
                !value.includes('$rfp') &&
                !value.includes(encodeURIComponent('$rfp')),
                'no invalid policy rides in the query: ' + value);
            }
          }
        }
        entries = await insertAndReadRaw(metaFrame, 't71-rfp-never',
          'document.querySelector(\'meta[name="referrer"]\')' +
          '.setAttribute("content", "never")');
        if (entries) {
          for (const entry of entries) {
            const dest = entry.attrs.src || entry.attrs.href;
            assert.ok(dest.includes('$rfp=no-referrer') ||
              dest.includes('%24rfp=no-referrer'),
              'the legacy meta value stands canonical: ' + dest);
          }
        }
        entries = await insertAndReadRaw(metaFrame, 't71-rfp-origin',
          'document.querySelector(\'meta[name="referrer"]\')' +
          '.setAttribute("content", " ORIGIN ")');
        if (entries) {
          for (const entry of entries) {
            const dest = entry.attrs.src || entry.attrs.href;
            assert.ok(dest.includes('$rfp=origin') ||
              dest.includes('%24rfp=origin'),
              'the meta value stands canonical: ' + dest);
          }
        }
        await typeAddress(page,
          fixtureBase + '/referrer-header-page?hdr=bogus-origin');
        await atUrl(page,
          fixtureBase + '/referrer-header-page?hdr=bogus-origin');
        const hdrFrame = await activeFrame(page);
        entries = await insertAndReadRaw(hdrFrame, 't71-rfp-hdr');
        if (entries) {
          for (const entry of entries) {
            const dest = entry.attrs.src || entry.attrs.href;
            assert.ok(dest.includes('$rfp=origin') ||
              dest.includes('%24rfp=origin'),
              'the header list stands at its last valid token: ' +
                dest);
            assert.ok(!dest.includes('bogus'),
              'no invalid header token rides: ' + dest);
          }
        }
        await typeAddress(page,
          fixtureBase + '/referrer-header-page?hdr=invalid');
        await atUrl(page,
          fixtureBase + '/referrer-header-page?hdr=invalid');
        const invFrame = await activeFrame(page);
        entries = await insertAndReadRaw(invFrame, 't71-rfp-inv');
        if (entries) {
          for (const entry of entries) {
            const dest = entry.attrs.src || entry.attrs.href;
            assert.ok(!dest.includes('$rfp') &&
              !dest.includes('%24rfp') && !dest.includes('bogus'),
              'an invalid header policy rides nowhere: ' + dest);
          }
        }
        await assertNoDirect(direct, 400,
          'no referrer-policy case reaches the fixture directly');
      });
    });
  });
  it('NEW-T72: a meta Content-Security-Policy does not bind the proxied document', async () => {
    const { appBase, fixtureBase } = await ensureServers();
    await withBrowser(launchBrowserStrictCsp(), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      const { page } = await openShell(
        context, appBase, '/container.html', { viaDom: true });
      await withFailureArtifacts('NEW-T72', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        await page.click('#address');
        await page.fill('#address', fixtureBase + '/meta-csp-page');
        await page.press('#address', 'Enter');
        await page.waitForSelector(
          '.tab.is-active .tab-title:text-is("Meta CSP Probe")',
          { timeout: 15000 });
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const wait = (ms) =>
            new Promise((resolve) => setTimeout(resolve, ms));
          const policy = "script-src 'none'; img-src 'none'";
          const res = {
            initialInline: window.__metaCspInline || 0,
            initialMetas: [...document.querySelectorAll('meta')]
              .map((m) => m.getAttribute('http-equiv')),
            cases: {},
            extra: {},
          };
          /* A meta standing in the body, moved into the head:
           * the served markup's policy stands nowhere the
           * browser can enforce it from. */
          const bodyMeta = document.body.querySelector('meta');
          if (bodyMeta) document.head.append(bodyMeta);
          const probe = async (name, setup) => {
            window.__t72 = 0;
            const meta = setup();
            const script = document.createElement('script');
            script.textContent = 'window.__t72 = 1';
            document.body.append(script);
            script.remove();
            await wait(20);
            res.cases[name] = {
              ran: window.__t72 === 1,
              equiv: meta ? meta.getAttribute('http-equiv') : null,
              httpEquiv: meta && 'httpEquiv' in meta
                ? meta.httpEquiv : null,
              content: meta ? meta.getAttribute('content') : null,
            };
            if (meta) meta.remove();
          };
          await probe('servedBodyMetaMoved', () => bodyMeta);
          await probe('propertyBeforeInsert', () => {
            const m = document.createElement('meta');
            m.httpEquiv = 'Content-Security-Policy';
            m.content = policy;
            document.head.append(m);
            return m;
          });
          await probe('contentAfterInsert', () => {
            const m = document.createElement('meta');
            m.httpEquiv = 'Content-Security-Policy';
            document.head.append(m);
            m.content = policy;
            return m;
          });
          await probe('httpEquivAfterInsert', () => {
            const m = document.createElement('meta');
            m.content = policy;
            document.head.append(m);
            m.httpEquiv = 'Content-Security-Policy';
            return m;
          });
          await probe('setAttributeAfterInsert', () => {
            const m = document.createElement('meta');
            m.setAttribute('content', policy);
            document.head.append(m);
            m.setAttribute('http-equiv', 'Content-Security-Policy');
            return m;
          });
          await probe('setAttributeUpper', () => {
            const m = document.createElement('meta');
            m.setAttribute('CONTENT', policy);
            document.head.append(m);
            m.setAttribute('HTTP-EQUIV', 'CONTENT-SECURITY-POLICY');
            return m;
          });
          await probe('setAttributeNSNull', () => {
            const m = document.createElement('meta');
            m.setAttribute('content', policy);
            document.head.append(m);
            m.setAttributeNS(null, 'http-equiv',
              'Content-Security-Policy');
            return m;
          });
          await probe('setAttributeNSEmpty', () => {
            const m = document.createElement('meta');
            m.setAttribute('content', policy);
            document.head.append(m);
            m.setAttributeNS('', 'http-equiv',
              'Content-Security-Policy');
            return m;
          });
          await probe('attrValue', () => {
            const m = document.createElement('meta');
            m.setAttribute('http-equiv', 'refresh');
            m.setAttribute('content', policy);
            document.head.append(m);
            m.getAttributeNode('http-equiv').value =
              'Content-Security-Policy';
            return m;
          });
          await probe('attrTextContent', () => {
            const m = document.createElement('meta');
            m.setAttribute('http-equiv', 'refresh');
            m.setAttribute('content', policy);
            document.head.append(m);
            m.getAttributeNode('http-equiv').textContent =
              'Content-Security-Policy';
            return m;
          });
          await probe('setAttributeNode', () => {
            const m = document.createElement('meta');
            m.setAttribute('http-equiv', 'refresh');
            m.setAttribute('content', policy);
            document.head.append(m);
            const previous = m.getAttributeNode('http-equiv');
            const attr = document.createAttribute('http-equiv');
            attr.value = 'Content-Security-Policy';
            res.extra.setAttributeNodeReturn =
              m.setAttributeNode(attr) === previous;
            return m;
          });
          await probe('setNamedItem', () => {
            const m = document.createElement('meta');
            m.setAttribute('content', policy);
            document.head.append(m);
            const attr = document.createAttribute('http-equiv');
            attr.value = 'Content-Security-Policy';
            m.attributes.setNamedItem(attr);
            return m;
          });
          await probe('setAttributeNodeNS', () => {
            const m = document.createElement('meta');
            m.setAttribute('content', policy);
            document.head.append(m);
            const attr = document.createAttributeNS(
              null, 'http-equiv');
            attr.value = 'Content-Security-Policy';
            m.setAttributeNodeNS(attr);
            return m;
          });
          await probe('setNamedItemNS', () => {
            const m = document.createElement('meta');
            m.setAttribute('content', policy);
            document.head.append(m);
            const attr = document.createAttributeNS(
              null, 'http-equiv');
            attr.value = 'Content-Security-Policy';
            m.attributes.setNamedItemNS(attr);
            return m;
          });
          await probe('clone', () => {
            const m = document.createElement('meta');
            m.setAttribute('http-equiv', 'Content-Security-Policy');
            m.setAttribute('content', policy);
            const clone = m.cloneNode();
            document.head.append(clone);
            return clone;
          });
          await probe('fragment', () => {
            const m = document.createElement('meta');
            m.setAttribute('http-equiv', 'Content-Security-Policy');
            m.setAttribute('content', policy);
            const fragment = document.createDocumentFragment();
            fragment.append(m);
            document.head.append(fragment);
            return m;
          });
          await probe('bodyThenHead', () => {
            const m = document.createElement('meta');
            m.setAttribute('http-equiv', 'Content-Security-Policy');
            m.setAttribute('content', policy);
            document.body.append(m);
            document.head.append(m);
            return m;
          });
          await probe('importNode', () => {
            const doc =
              document.implementation.createHTMLDocument('t72');
            const m = doc.createElement('meta');
            m.setAttribute('http-equiv', 'Content-Security-Policy');
            m.setAttribute('content', policy);
            const imported = document.importNode(m);
            document.head.append(imported);
            return imported;
          });
          await probe('innerHTMLHead', () => {
            document.head.insertAdjacentHTML('beforeend',
              '<meta http-equiv="Content-Security-Policy" ' +
              'content="' + policy + '">');
            return document.head.querySelector('meta[http-equiv]');
          });
          await probe('templateClone', () => {
            const template = document.createElement('template');
            template.innerHTML =
              '<meta http-equiv="Content-Security-Policy" ' +
              'content="' + policy + '">';
            document.head.append(template.content.cloneNode(true));
            return document.head.querySelector('meta[http-equiv]');
          });
          await probe('domParser', () => {
            const doc = new DOMParser().parseFromString(
              '<meta http-equiv="Content-Security-Policy" ' +
              'content="' + policy + '">', 'text/html');
            const m = doc.querySelector('meta');
            if (m) document.head.append(m);
            return m;
          });
          await probe('domParserXml', () => {
            const doc = new DOMParser().parseFromString(
              '<html xmlns="http://www.w3.org/1999/xhtml"><head>' +
              '<meta http-equiv="Content-Security-Policy" ' +
              'content="' + policy + '"/></head><body/></html>',
              'application/xhtml+xml');
            const m = doc.querySelector('meta');
            if (m) document.head.append(m);
            return m;
          });
          await probe('domParserXmlTemplate', () => {
            const doc = new DOMParser().parseFromString(
              '<html xmlns="http://www.w3.org/1999/xhtml"><head>' +
              '<template><meta ' +
              'http-equiv="Content-Security-Policy" ' +
              'content="' + policy + '"/></template>' +
              '</head><body/></html>',
              'application/xhtml+xml');
            const template = doc.querySelector('template');
            const fragment = template.content.cloneNode(true);
            const m = fragment.querySelector('meta');
            document.head.append(fragment);
            return m;
          });
          await probe('paddedValue', () => {
            const m = document.createElement('meta');
            m.setAttribute('http-equiv',
              ' Content-Security-Policy ');
            m.setAttribute('content', policy);
            document.head.append(m);
            return m;
          });
          await probe('svgMeta', () => {
            const m = document.createElementNS(
              'http://www.w3.org/2000/svg', 'meta');
            m.setAttribute('http-equiv', 'Content-Security-Policy');
            m.setAttribute('content', policy);
            document.head.append(m);
            return m;
          });
          await probe('namespacedEquiv', () => {
            const m = document.createElement('meta');
            m.setAttributeNS('http://www.w3.org/1999/xhtml',
              'http-equiv', 'Content-Security-Policy');
            m.setAttribute('content', policy);
            document.head.append(m);
            return m;
          });

          /* An image loads beside a gated meta. */
          const imgMeta = document.createElement('meta');
          imgMeta.httpEquiv = 'Content-Security-Policy';
          imgMeta.content = policy;
          document.head.append(imgMeta);
          res.extra.imgLoaded = await new Promise((resolve) => {
            const img = document.createElement('img');
            img.onload = () => resolve(true);
            img.onerror = () => resolve(false);
            img.src = '/icon.png?t72=1';
            document.body.append(img);
          });
          imgMeta.remove();

          /* Forms naming no policy stand as written. */
          const div = document.createElement('div');
          div.setAttribute('http-equiv', 'Content-Security-Policy');
          res.extra.divEquiv = div.getAttribute('http-equiv');
          const refresh = document.createElement('meta');
          refresh.setAttribute('http-equiv', 'refresh');
          res.extra.refreshEquiv = refresh.getAttribute('http-equiv');
          const nonString = document.createElement('meta');
          nonString.setAttribute('content', policy);
          document.head.append(nonString);
          nonString.setAttribute('http-equiv', {
            toString: () => 'Content-Security-Policy',
          });
          res.extra.nonStringValue =
            nonString.getAttribute('http-equiv');
          nonString.setAttribute(
            { toString: () => 'http-equiv' },
            'Content-Security-Policy');
          res.extra.nonStringName =
            nonString.getAttribute('http-equiv');
          nonString.remove();
          return res;
        });

        assert.equal(out.initialInline, 1,
          'the served page script ran under its meta CSP');
        assert.ok(!out.initialMetas.includes(
          'Content-Security-Policy'),
          'no served meta CSP stands: ' + out.initialMetas);
        for (const [name, result] of Object.entries(out.cases)) {
          assert.equal(result.ran, true,
            name + ': the following inline script ran');
        }
        for (const name of [
          'propertyBeforeInsert', 'contentAfterInsert',
          'httpEquivAfterInsert', 'setAttributeAfterInsert',
          'setAttributeUpper', 'setAttributeNSNull',
          'setAttributeNSEmpty', 'attrValue', 'attrTextContent',
          'setAttributeNode', 'setNamedItem', 'setAttributeNodeNS',
          'setNamedItemNS', 'clone', 'fragment',
          'bodyThenHead', 'importNode', 'domParserXml',
          'domParserXmlTemplate',
        ]) {
          assert.equal(out.cases[name].equiv, null,
            name + ': http-equiv stands taken off');
          assert.equal(out.cases[name].httpEquiv, '',
            name + ': httpEquiv reads empty');
          assert.equal(out.cases[name].content,
            "script-src 'none'; img-src 'none'",
            name + ': content stands as written');
        }
        for (const name of ['innerHTMLHead', 'templateClone',
            'domParser']) {
          assert.equal(out.cases[name].equiv, null,
            name + ': no meta CSP stands in the head');
        }
        assert.equal(out.cases.paddedValue.equiv,
          ' Content-Security-Policy ',
          'a padded value stands as written');
        assert.equal(out.cases.svgMeta.equiv,
          'Content-Security-Policy',
          'an SVG meta stands as written');
        assert.equal(out.extra.imgLoaded, true,
          'an image loads beside a gated meta');
        assert.equal(out.extra.setAttributeNodeReturn, true,
          'setAttributeNode answers the replaced attribute');
        assert.equal(out.extra.divEquiv, 'Content-Security-Policy',
          'the attribute on another element stands');
        assert.equal(out.extra.refreshEquiv, 'refresh',
          'a refresh meta stands');
        assert.equal(out.cases.namespacedEquiv.equiv,
          'Content-Security-Policy',
          'a namespaced http-equiv stands');
        assert.equal(out.extra.nonStringValue, null,
          'a non-string CSP value stands taken off');
        assert.equal(out.extra.nonStringName, null,
          'a non-string http-equiv name stands taken off');
        await assertNoDirect(direct, 400,
          'no meta CSP case reaches the fixture directly');
        pageErrors.assertNoUnexpectedPageErrors();
      });
    });
  });


  it('NEW-T73: an XMLHttpRequest document stands rewritten', async () => {
    await withShellTest({ loadPath: '/' }, async (page, env) => {
      const { fixtureBase, context } = env;
      await withFailureArtifacts('NEW-T73', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        let proxiedRequests = 0;
        page.on('request', (req) => {
          if (req.url().includes('/sj/')) proxiedRequests++;
        });
        const frame = await activeFrame(page);
        const before = proxiedRequests;
        const out = await frame.evaluate(async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const xhr = (url, type) => new Promise((resolve, reject) => {
            const x = new XMLHttpRequest();
            x.open('GET', url);
            if (type !== undefined) x.responseType = type;
            x.onload = () => resolve(x);
            x.onerror = () => reject(new Error('xhr failed: ' + url));
            x.send();
          });
          const holder = document.createElement('div');
          document.body.appendChild(holder);
          const r = {};
          // responseType 'document': response and responseXML
          // answer the one document, rewritten on first access;
          // a re-access answers it again without scrubbing a
          // second time, so the readbacks still name the real
          // destinations.
          const xDoc = await xhr('/xml-xhtml-doc', 'document');
          const doc = xDoc.response;
          r.sameDoc = xDoc.responseXML === doc;
          r.href = doc.querySelector('a').getAttribute('href');
          r.img = doc.querySelector('img').getAttribute('src');
          r.reSame = xDoc.response === doc &&
            xDoc.responseXML === doc;
          r.hrefAgain = doc.querySelector('a').getAttribute('href');
          r.imgAgain = doc.querySelector('img').getAttribute('src');
          const img = document.importNode(
            doc.querySelector('img'), true);
          img.id = 't73-img';
          holder.appendChild(img);
          holder.appendChild(document.importNode(
            doc.querySelector('link'), true));
          const adopted = document.adoptNode(
            doc.querySelector('a'));
          adopted.id = 't73-a';
          holder.appendChild(adopted);
          r.adoptedHref = adopted.getAttribute('href');
          // The default responseType: responseXML answers the
          // SVG document, its image href and xlink:href loads
          // standing proxied once inserted.
          const xSvg = await xhr('/xml-svg-doc');
          const svgDoc = xSvg.responseXML;
          const images = svgDoc.querySelectorAll('image');
          r.svgHref = images[0].getAttribute('href');
          r.svgXlink = images[1].getAttribute('xlink:href');
          r.svgLink = svgDoc.querySelector('a')
            .getAttribute('href');
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          holder.appendChild(svg);
          for (const image of images) {
            svg.appendChild(document.importNode(image, true));
          }
          // A null document stands null, and a text answer's
          // responseXML stands null beside its string response.
          const xPng = await xhr('/icon.png', 'document');
          r.pngResponse = xPng.response;
          r.pngXml = xPng.responseXML;
          const xText = await xhr('/xml-xhtml-doc', 'text');
          try {
            xText.responseXML;
            r.textXml = 'no throw';
          } catch (err) {
            r.textXml = err.name;
          }
          r.textType = typeof xText.response;
          await wait(700);
          return r;
        });
        assert.equal(out.sameDoc, true,
          'response and responseXML answer the one document');
        assert.equal(out.reSame, true,
          'a re-access answers the same document');
        assert.equal(out.href, fixtureBase + '/p2?kw=t61-xhtml-link');
        assert.equal(out.img,
          fixtureBase + '/icon.png?kw=t61-xhtml-img');
        assert.equal(out.hrefAgain, out.href,
          'a re-access scrubs nothing a second time');
        assert.equal(out.imgAgain, out.img,
          'a re-access scrubs nothing a second time');
        assert.equal(out.adoptedHref, out.href,
          'an adopted link reads back real');
        assert.equal(out.svgHref,
          fixtureBase + '/icon.png?kw=t61-svg-image');
        assert.equal(out.svgXlink,
          fixtureBase + '/icon-blue.png?kw=t61-svg-xlink');
        assert.equal(out.svgLink,
          fixtureBase + '/p2?kw=t61-svg-link');
        assert.equal(out.pngResponse, null,
          'a non-document answer stands null as response');
        assert.equal(out.pngXml, null,
          'a non-document answer stands null as responseXML');
        assert.equal(out.textXml, 'InvalidStateError',
          'a text answer refuses responseXML as the browser does');
        assert.equal(out.textType, 'string',
          'a text answer stands a string as response');
        await assertNoDirect(direct, 400,
          'no XMLHttpRequest document node reaches the fixture ' +
            'directly');
        // Not vacuous: the four XHR answers and the four loads
        // the inserted nodes start (image, stylesheet, the two
        // SVG images) all issued proxied requests.
        assert.ok(proxiedRequests >= before + 8,
          'proxied requests issued: ' +
            (proxiedRequests - before));
        // The browser-held attributes stand proxied, not real:
        // the page realm reads its own address back either way,
        // so this is judged over CDP where it stands.
        const raw = await rawAttrEntries(page, context);
        if (raw !== null) {
          for (const [id, attr] of [['t73-img', 'src'],
            ['t73-a', 'href']]) {
            const entry = raw.find((e) => e.attrs.id === id);
            assert.ok(entry, id + ' stands in the document');
            assert.ok(entry.attrs[attr].includes('/sj/'),
              id + ' stands proxied in the browser: ' +
                entry.attrs[attr]);
            assert.ok(!entry.attrs[attr].includes(fixtureBase),
              id + ' names no real address in the browser: ' +
                entry.attrs[attr]);
          }
        }
      });
    });
  });

  it('NEW-T74: performance entries, load-position attributes and existence checks name the real site', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T74', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const seen = [];
            const obs = new PerformanceObserver((list) => {
              for (const e of list.getEntries()) seen.push(e);
            });
            for (const type of ['element',
              'largest-contentful-paint', 'longtask',
              'long-animation-frame']) {
              try {
                obs.observe({ type, buffered: true });
              } catch { /* the type stands absent */ }
            }
            const img = document.createElement('img');
            img.setAttribute('elementtiming', 't74-hero');
            img.src = fixture + '/icon.png?kw=t74-hero';
            img.width = 800;
            img.height = 800;
            document.body.append(img);
            const kid = document.createElement('iframe');
            kid.name = 't74kid';
            kid.src = fixture + '/?t74kid=1';
            document.body.append(kid);
            const anon = document.createElement('iframe');
            anon.src = fixture + '/?t74anon=1';
            document.body.append(anon);
            await wait(1200);
            for (let i = 0; i < 50; i++) {
              const kidUrl = kid.contentDocument &&
                kid.contentDocument.URL;
              const anonUrl = anon.contentDocument &&
                anon.contentDocument.URL;
              if (kidUrl && kidUrl.includes('t74kid') &&
                  anonUrl && anonUrl.includes('t74anon')) break;
              await wait(100);
            }
            const busy = () => {
              const t0 = performance.now();
              while (performance.now() - t0 < 90) {
                Math.sqrt(Math.random());
              }
            };
            busy();
            await wait(400);
            const script = document.createElement('script');
            script.textContent =
              'const t74t0 = performance.now();' +
              'while (performance.now() - t74t0 < 90) ' +
              '{ Math.sqrt(Math.random()); }';
            document.body.append(script);
            await wait(600);
            res.kidReady = !!kid.contentWindow;
            for (let attempt = 0; attempt < 5; attempt++) {
              for (const child of [kid, anon]) {
                try {
                  const childScript =
                    child.contentDocument.createElement('script');
                  childScript.textContent =
                    'setTimeout(() => {' +
                    'const t74c0 = performance.now();' +
                    'while (performance.now() - t74c0 < 150) ' +
                    '{ Math.sqrt(Math.random()); }}, 0);';
                  child.contentDocument.body.append(childScript);
                } catch { /* the attribution checks say so */ }
              }
              await wait(500);
              const named = seen.some((e) =>
                e.entryType === 'longtask' && e.attribution &&
                e.attribution.some(
                  (a) => a.containerName === 't74kid'));
              if (named) break;
            }
            window.__t74seen = seen;
            window.__t74obs = obs;
            res.canShare = typeof navigator.canShare === 'function'
              ? {
                title: navigator.canShare({ title: 't74' }),
                empty: navigator.canShare({}),
                url: navigator.canShare({ url: '/t74' }),
              }
              : null;
            res.bluetooth = !!navigator.bluetooth;
            res.xr = !!navigator.xr;
            return res;
          }, fixtureBase);

          const perf = await frame.evaluate(() => {
            const seen = window.__t74seen;
            const dump = (e) => ({
              type: e.entryType,
              ctor: e.constructor.name,
              name: e.name,
              url: 'url' in e ? e.url : undefined,
              json: e.toJSON(),
              attribution: e.attribution
                ? e.attribution.map((a) => ({
                  containerType: a.containerType,
                  containerSrc: a.containerSrc,
                  containerName: a.containerName,
                  json: a.toJSON(),
                }))
                : undefined,
              scripts: e.scripts
                ? e.scripts.map((s) => ({
                  sourceURL: s.sourceURL,
                  invoker: s.invoker,
                  json: s.toJSON(),
                }))
                : undefined,
            });
            const byType = {};
            for (const e of seen) {
              (byType[e.entryType] = byType[e.entryType] || [])
                .push(dump(e));
            }
            const loaf = performance
              .getEntriesByType('long-animation-frame');
            return {
              byType,
              loafIdentity: loaf.length > 0 &&
                seen.includes(loaf[loaf.length - 1]),
              loaf: loaf.map(dump),
              records: window.__t74obs.takeRecords().map(dump),
              resourceJson: performance
                .getEntriesByType('resource')
                .map((e) => e.toJSON().name),
            };
          });

          const noProxied = (value, label) => {
            assert.ok(!JSON.stringify(value).includes('/sj/'),
              label + ' names no proxied address: ' +
                JSON.stringify(value));
          };
          expectApi('element timing entries',
            !!perf.byType.element, ['chromium']);
          expectApi('longtask entries',
            !!perf.byType.longtask, ['chromium']);
          expectApi('long animation frame entries',
            perf.loaf.length > 0, ['chromium']);
          if (perf.byType.element) {
            const hero = perf.byType.element.find(
              (e) => e.url && e.url.includes('t74-hero'));
            assert.ok(hero, 'an element timing entry stands: ' +
              JSON.stringify(perf.byType.element));
            assert.equal(hero.url,
              fixtureBase + '/icon.png?kw=t74-hero');
            assert.equal(hero.json.url, hero.url);
            noProxied(hero, 'element timing');
          }
          if (perf.byType['largest-contentful-paint']) {
            for (const e of
              perf.byType['largest-contentful-paint']) {
              noProxied(e, 'largest contentful paint');
              if (e.url) {
                assert.ok(e.url.startsWith(fixtureBase),
                  'LCP url names the site: ' + e.url);
                assert.equal(e.json.url, e.url);
              }
            }
          }
          if (perf.byType.longtask) {
            noProxied(perf.byType.longtask, 'longtask');
            const attrs = perf.byType.longtask
              .flatMap((e) => e.attribution || []);
            for (const a of attrs) {
              assert.ok(!/^yoroxy-/.test(a.containerName),
                'no internal frame name: ' + a.containerName);
              assert.equal(a.json.containerName, a.containerName);
              assert.equal(a.json.containerSrc, a.containerSrc);
              if (a.containerSrc) {
                assert.ok(a.containerSrc.startsWith(fixtureBase),
                  'containerSrc names the site: ' +
                    a.containerSrc);
              }
            }
            const kid = attrs.find(
              (a) => a.containerName === 't74kid');
            assert.ok(kid,
              'the named child attribution stands: ' +
                JSON.stringify(attrs));
            assert.ok(kid.containerSrc.includes('t74kid'),
              'the child containerSrc: ' + kid.containerSrc);
            for (const a of attrs) {
              if (a.containerSrc.includes('t74anon')) {
                assert.equal(a.containerName, '',
                  'an unnamed child reads no minted name');
              }
            }
          }
          if (perf.loaf.length) {
            noProxied(perf.loaf, 'long animation frame');
            const scripts = perf.loaf
              .flatMap((e) => e.scripts || []);
            for (const s of scripts) {
              if (s.sourceURL) {
                assert.ok(s.sourceURL.startsWith(fixtureBase),
                  'script sourceURL names the site: ' +
                    s.sourceURL);
                assert.equal(s.json.sourceURL, s.sourceURL);
              }
              assert.ok(!String(s.invoker).includes('/sj/'),
                'script invoker names no proxied address: ' +
                  s.invoker);
            }
          }
          assert.ok(!JSON.stringify(perf).includes('/internal/'),
            'no entry names an internal document: ' +
              JSON.stringify(perf.byType.longtask));
          noProxied(perf.records, 'takeRecords');
          noProxied(perf.resourceJson, 'resource toJSON names');
          /* Headless Chromium stands no share sheet, so
           * canShare stands absent here; if an engine gains
           * it, the checks below start running on purpose. */
          expectApi('navigator.canShare', !!out.canShare, []);
          if (out.canShare) {
            assert.equal(out.canShare.title, true,
              'canShare stands for a title alone');
            assert.equal(out.canShare.empty, false,
              'canShare refuses an empty dictionary');
            assert.equal(out.canShare.url, true);
          }

          // Load-position attributes the rewriter does not reach.
          const attrs = await frame.evaluate(async (fixture) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const holder = document.createElement('div');
            holder.innerHTML =
              '<applet id="t74-applet" code="' + fixture +
                '/t74-applet.class" object="' + fixture +
                '/t74-applet.ser"></applet>' +
              '<menu><menuitem id="t74-menuitem" icon="' +
                fixture + '/t74-menu.png"></menuitem></menu>' +
              '<math id="t74-math" altimg="' + fixture +
                '/t74-math.png"><mi>x</mi></math>' +
              '<link id="t74-link" profile="' + fixture +
                '/t74-profile">' +
              '<img id="t74-vrml" vrml="' + fixture +
                '/t74-vrml.wrl">' +
              '<div id="t74-datasrc" datasrc="' + fixture +
                '/t74-datasrc"></div>' +
              '<portal id="t74-portal" src="' + fixture +
                '/t74-portal"></portal>' +
              '<webview id="t74-webview" src="' + fixture +
                '/t74-webview" preload="' + fixture +
                '/t74-preload.js"></webview>' +
              '<browser id="t74-browser" src="' + fixture +
                '/t74-browser"></browser>' +
              '<layer id="t74-layer" src="' + fixture +
                '/t74-layer"></layer>' +
              '<ilayer id="t74-ilayer" src="' + fixture +
                '/t74-ilayer"></ilayer>' +
              '<meta id="t74-ms-config" ' +
                'name="msapplication-config" content="' +
                fixture + '/t74-browserconfig.xml">' +
              '<meta id="t74-ms-starturl" ' +
                'name="msapplication-starturl" content="' +
                fixture + '/t74-start">' +
              '<meta id="t74-ms-logo" ' +
                'name="msapplication-square150x150logo" ' +
                'content="' + fixture + '/t74-logo.png">' +
              '<applet id="t74-applet-param">' +
              '<param id="t74-param-movie" name="movie" value="' +
              fixture + '/t74-movie.swf">' +
              '<param id="t74-param-other" name="label" value="' +
              fixture + '/t74-label">' +
              '</applet>' +
              '<object id="t74-object-param">' +
              '<param id="t74-object-movie" name="movie" value="' +
              fixture + '/t74-object-movie.swf">' +
              '<param id="t74-object-other" name="label" value="' +
              fixture + '/t74-object-label">' +
              '</object>';
            document.body.append(holder);
            const dyn = document.createElement('applet');
            dyn.id = 't74-applet-dyn';
            document.body.append(dyn);
            dyn.setAttribute('code', fixture + '/t74-dyn.class');
            const dynPortal = document.createElement('portal');
            dynPortal.id = 't74-portal-dyn';
            document.body.append(dynPortal);
            dynPortal.setAttribute('src', fixture + '/t74-dyn-portal');
            await wait(400);
            const read = (id, name) => {
              const el = document.getElementById(id);
              return el ? el.getAttribute(name) : null;
            };
            return {
              code: read('t74-applet', 'code'),
              object: read('t74-applet', 'object'),
              icon: read('t74-menuitem', 'icon'),
              altimg: read('t74-math', 'altimg'),
              profile: read('t74-link', 'profile'),
              vrml: read('t74-vrml', 'vrml'),
              datasrc: read('t74-datasrc', 'datasrc'),
              dyn: read('t74-applet-dyn', 'code'),
              portal: read('t74-portal', 'src'),
              webview: read('t74-webview', 'src'),
              preload: read('t74-webview', 'preload'),
              browser: read('t74-browser', 'src'),
              layer: read('t74-layer', 'src'),
              ilayer: read('t74-ilayer', 'src'),
              msConfig: read('t74-ms-config', 'content'),
              msStarturl: read('t74-ms-starturl', 'content'),
              msLogo: read('t74-ms-logo', 'content'),
              paramMovie: read('t74-param-movie', 'value'),
              paramOther: read('t74-param-other', 'value'),
              objectMovie: read('t74-object-movie', 'value'),
              objectOther: read('t74-object-other', 'value'),
              dynPortal: read('t74-portal-dyn', 'src'),
            };
          }, fixtureBase);
          assert.equal(attrs.code, fixtureBase + '/t74-applet.class');
          assert.equal(attrs.object,
            fixtureBase + '/t74-applet.ser');
          assert.equal(attrs.icon, fixtureBase + '/t74-menu.png');
          assert.equal(attrs.altimg, fixtureBase + '/t74-math.png');
          assert.equal(attrs.profile,
            fixtureBase + '/t74-profile');
          assert.equal(attrs.vrml, fixtureBase + '/t74-vrml.wrl');
          assert.equal(attrs.datasrc,
            fixtureBase + '/t74-datasrc');
          assert.equal(attrs.dyn, fixtureBase + '/t74-dyn.class');
          assert.equal(attrs.portal, fixtureBase + '/t74-portal');
          assert.equal(attrs.webview, fixtureBase + '/t74-webview');
          assert.equal(attrs.preload,
            fixtureBase + '/t74-preload.js');
          assert.equal(attrs.browser, fixtureBase + '/t74-browser');
          assert.equal(attrs.layer, fixtureBase + '/t74-layer');
          assert.equal(attrs.ilayer, fixtureBase + '/t74-ilayer');
          assert.equal(attrs.msConfig,
            fixtureBase + '/t74-browserconfig.xml');
          assert.equal(attrs.msStarturl,
            fixtureBase + '/t74-start');
          assert.equal(attrs.msLogo, fixtureBase + '/t74-logo.png');
          assert.equal(attrs.paramMovie,
            fixtureBase + '/t74-movie.swf');
          assert.equal(attrs.paramOther,
            fixtureBase + '/t74-label');
          assert.equal(attrs.objectMovie,
            fixtureBase + '/t74-object-movie.swf');
          assert.equal(attrs.objectOther,
            fixtureBase + '/t74-object-label');
          assert.equal(attrs.dynPortal,
            fixtureBase + '/t74-dyn-portal');
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            for (const [id, name] of [['t74-applet', 'code'],
              ['t74-applet', 'object'], ['t74-menuitem', 'icon'],
              ['t74-math', 'altimg'], ['t74-link', 'profile'],
              ['t74-vrml', 'vrml'], ['t74-datasrc', 'datasrc'],
              ['t74-applet-dyn', 'code'], ['t74-portal', 'src'],
              ['t74-webview', 'src'], ['t74-webview', 'preload'],
              ['t74-browser', 'src'], ['t74-layer', 'src'],
              ['t74-ilayer', 'src'], ['t74-ms-config', 'content'],
              ['t74-ms-starturl', 'content'],
              ['t74-ms-logo', 'content'],
              ['t74-param-movie', 'value'],
              ['t74-object-movie', 'value'],
              ['t74-portal-dyn', 'src']]) {
              const entry = raw.find((e) => e.attrs.id === id);
              assert.ok(entry, id + ' stands in the document');
              assert.ok(entry.attrs[name] &&
                entry.attrs[name].includes('/sj/'),
                id + ' ' + name + ' stands proxied raw: ' +
                  entry.attrs[name]);
              assert.ok(!entry.attrs[name].includes(fixtureBase),
                id + ' ' + name + ' names no real address raw');
            }
            const other = raw.find(
              (e) => e.attrs.id === 't74-param-other');
            assert.ok(other, 't74-param-other stands in the document');
            assert.equal(other.attrs.value,
              fixtureBase + '/t74-label',
              'a param value under a non-load name stands ' +
              'as written raw');
            const objectOther = raw.find(
              (e) => e.attrs.id === 't74-object-other');
            assert.ok(objectOther,
              't74-object-other stands in the document');
            assert.equal(objectOther.attrs.value,
              fixtureBase + '/t74-object-label',
              'an object param value under a non-load name ' +
              'stands as written raw');
          }

          // Existence checks prompt as their request APIs do.
          /* Headless Chromium stands no Bluetooth adapter, so
           * the API stands absent here; if an engine gains it,
           * the check below starts running on purpose. */
          expectApi('navigator.bluetooth', out.bluetooth, []);
          if (out.bluetooth) {
            await frame.evaluate(() => {
              window.__t74bt = navigator.bluetooth
                .getAvailability()
                .then((v) => 'value:' + v,
                  (e) => 'err:' + e.name);
            });
            await decide(page, 'block');
            assert.equal(
              await frame.evaluate(() => window.__t74bt),
              'value:false',
              'a denied Bluetooth availability check is false');
          }
          expectApi('navigator.xr', out.xr, ['chromium']);
          if (out.xr) {
            const inline = await frame.evaluate(() =>
              navigator.xr.isSessionSupported('inline')
                .then((v) => 'value:' + v,
                  (e) => 'err:' + e.name));
            assert.ok(inline.startsWith('value:'),
              'an inline XR check runs unprompted: ' + inline);
            await frame.evaluate(() => {
              window.__t74xr = navigator.xr
                .isSessionSupported('immersive-vr')
                .then((v) => 'value:' + v,
                  (e) => 'err:' + e.name);
            });
            await decide(page, 'block');
            assert.equal(
              await frame.evaluate(() => window.__t74xr),
              'value:false',
              'a denied immersive XR support check is false');
          }
          await assertNoDirect(direct, 600,
            'no NEW-T74 case reaches the fixture origin directly');
        });
      });
  });

  it('NEW-T75: data: documents load through the proxy and keep the gates', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T75', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const headers = async () =>
          (await (await fetch(fixtureBase + '/compat-state')).json()).headers;
        const cases = async () => (await headers()).map((h) =>
          h.path.split('case=')[1]);
        await fetch(fixtureBase + '/compat-reset');
        await typeAddress(page, fixtureBase + '/data-frame-page');
        let seen = await pollUntil(cases,
          (labels) => ['data-static-img', 'data-static-fetch',
            'data-b64-img', 'data-xhtml-img'].every(
            (label) => labels.includes(label)),
          { message: 'the data: document loads reached the fixture' });
        for (const label of ['data-static-img', 'data-static-fetch',
            'data-b64-img', 'data-xhtml-img']) {
          assert.ok(seen.includes(label),
            label + ' reached the fixture through the proxy: ' + seen);
        }
        for (const h of await headers()) {
          assert.ok(h.origin === null || h.origin === 'null',
            'a data: document load carries an opaque origin: ' +
            JSON.stringify(h));
          assert.equal(h.referer, null,
            'a data: document load names no referer');
        }
        await fetch(fixtureBase + '/compat-reset');
        await typeAddress(page, fixtureBase + '/data-frameset-page');
        seen = await pollUntil(cases,
          (labels) => labels.includes('data-frame-img'),
          { message: 'the frame data: document loaded' });
        assert.ok(seen.includes('data-frame-img'),
          'a frame data: document loads through the proxy: ' + seen);
        await fetch(fixtureBase + '/compat-reset');
        await typeAddress(page, fixtureBase + '/child-location-page');
        seen = await pollUntil(cases,
          (labels) => ['child-loc-assign', 'child-loc-href',
            'child-loc-set', 'child-doc-loc', 'child-loc-desc',
            'child-frames-loc'].every(
            (label) => labels.includes(label)),
          { message: 'the child location loads reached the fixture' });
        for (const label of ['child-loc-assign', 'child-loc-href',
            'child-loc-set', 'child-doc-loc', 'child-loc-desc',
            'child-frames-loc']) {
          assert.ok(seen.includes(label),
            label + ' loads through the proxy: ' + seen);
        }
        /* The gates stand inside a data: document as in any
         * proxied document: no device list, no badge on the
         * shell, no granted permission. */
        await typeAddress(page, fixtureBase + '/p3');
        await atUrl(page, fixtureBase + '/p3');
        const frame = await activeFrame(page);
        const gates = await frame.evaluate(() => new Promise((res) => {
          const code =
            'Promise.all([' +
            ' navigator.mediaDevices' +
            '  ? navigator.mediaDevices.enumerateDevices()' +
            '      .then((d) => "devices:" + d.length,' +
            '        (e) => "devices-err:" + e.name)' +
            '  : "devices:absent",' +
            ' navigator.setAppBadge' +
            '  ? navigator.setAppBadge(3).then(() => "badge:ok",' +
            '      (e) => "badge-err:" + e.name)' +
            '  : "badge:absent",' +
            ' navigator.permissions.query({ name: "camera" })' +
            '  .then((s) => "camera:" + s.state,' +
            '    (e) => "camera-err:" + e.name)' +
            ']).then((r) => parent.postMessage(' +
            '  { gates: r, origin: location.origin }, "*"));';
          addEventListener('message', (e) => {
            if (e.data && e.data.gates) res(e.data);
          });
          const f = document.createElement('iframe');
          f.src = 'data:text/html,<script>' + code + '<' + '/script>';
          document.body.appendChild(f);
          setTimeout(() => res(null), 4000);
        }));
        assert.ok(gates, 'the data: document answered');
        assert.equal(gates.origin, 'null',
          'a data: document stands on an opaque origin');
        assert.ok(gates.gates.includes('devices:0') ||
          gates.gates.includes('devices:absent'),
          'no device list inside a data: document: ' + gates.gates);
        assert.ok(!gates.gates.includes('camera:granted'),
          'no granted permission inside a data: document: ' +
          gates.gates);
        await assertNoDirect(direct, 600,
          'no NEW-T75 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T121: a running SpeechRecognition refuses a second start synchronously, and start(track) reaches the native call', async () => {
    await withShellTest({
      loadPath: '/',
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['microphone'] },
    }, async (page) => {
      await withFailureArtifacts('NEW-T121', page, async () => {
        const frame = await activeFrame(page);
        const present = await frame.evaluate(() => {
          const Ctor = window.SpeechRecognition ||
            window.webkitSpeechRecognition;
          if (!Ctor) return false;
          const r = new Ctor();
          window.__speech = { r, events: [] };
          for (const type of ['start', 'audiostart', 'error', 'end']) {
            r.addEventListener(type, (ev) => {
              window.__speech.events.push(
                type + (ev.error ? ':' + ev.error : '') +
                (ev.isTrusted ? '' : ':synthetic'));
            });
          }
          r.start();
          return true;
        });
        assert.equal(present, true,
          'SpeechRecognition stands in this browser');
        await decide(page, 'allow');
        // The native recognition stands running (no end event
        // of its own in this environment): a second start is
        // the synchronous InvalidStateError a browser throws,
        // with no second prompt and no error/end pair.
        const second = await frame.evaluate(async () => {
          await new Promise((r) => setTimeout(r, 400));
          let name = 'no-throw';
          try { window.__speech.r.start(); } catch (err) {
            name = err.name;
          }
          return { name, events: [...window.__speech.events] };
        });
        assert.equal(second.name, 'InvalidStateError',
          'a second start while running throws synchronously: ' +
            JSON.stringify(second));
        assert.equal(await promptVisible(page), false,
          'a second start while running asks nothing again');
        assert.ok(!second.events.some((e) => e.startsWith('error')),
          'a second start fires no error event: ' + second.events);

        // A synthetic end the page dispatches stops nothing
        // and frees no second start; the recognition's own
        // end after abort does.
        const afterSynthetic = await frame.evaluate(() => {
          window.__speech.r.dispatchEvent(new Event('end'));
          let name = 'no-throw';
          try { window.__speech.r.start(); } catch (err) {
            name = err.name;
          }
          return name;
        });
        assert.equal(afterSynthetic, 'InvalidStateError',
          'a synthetic end frees no second start');
        await frame.evaluate(() => { window.__speech.r.abort(); });
        await frame.waitForFunction(
          () => window.__speech.events.includes('end'),
          null, { timeout: 15000, polling: 50 });
        const restarted = await frame.evaluate(() => {
          let name = 'no-throw';
          try { window.__speech.r.start(); } catch (err) {
            name = err.name;
          }
          return name;
        });
        assert.equal(restarted, 'no-throw',
          'a start after the recognition ended stands');
        await decide(page, 'allow');
        await frame.evaluate(async () => {
          await new Promise((r) => setTimeout(r, 400));
          window.__speech.r.abort();
        });
        await frame.waitForFunction(
          () => window.__speech.events
            .filter((e) => e === 'end').length >= 2,
          null, { timeout: 15000, polling: 50 });

        // start(track): the track reaches the native call,
        // whose recognition then actually starts (a start
        // event) where a trackless one in this environment
        // stands silent. The microphone request for the track
        // and the recognition's own ask are two prompts.
        const trackAsk = frame.evaluate(async () => {
          const stream = await navigator.mediaDevices
            .getUserMedia({ audio: true });
          window.__speechTrack = stream.getAudioTracks()[0];
          return window.__speechTrack.kind;
        });
        await decide(page, 'allow');
        assert.equal(await trackAsk, 'audio');
        await frame.evaluate(() => {
          const Ctor = window.SpeechRecognition ||
            window.webkitSpeechRecognition;
          const r = new Ctor();
          window.__speech2 = { r, events: [] };
          for (const type of ['start', 'audiostart', 'error', 'end']) {
            r.addEventListener(type, (ev) => {
              window.__speech2.events.push(
                type + (ev.error ? ':' + ev.error : ''));
            });
          }
          r.start(window.__speechTrack);
        });
        await decide(page, 'allow');
        await frame.waitForFunction(
          () => window.__speech2.events.includes('start'),
          null, { timeout: 15000, polling: 50 });
        await frame.evaluate(() => {
          try { window.__speech2.r.abort(); } catch (err) { /* ended */ }
          window.__speechTrack.stop();
        });
      });
    });
  });

});
