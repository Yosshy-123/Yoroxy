/*
 * Proxied-page behaviour coverage, part 5:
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
 *            navigator.vibrate stands ungated.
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
 *            stand removed.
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
 *   NEW-T75  a data: document in an iframe or frame - static
 *            markup, base64, XHTML, a frameset frame, and a
 *            child frame navigated by its location in every
 *            form - loads its cross-origin image and fetch
 *            through the proxy under an opaque origin, and
 *            the permission and device gates stand in it as
 *            in any proxied document. No case reaches the
 *            fixture origin directly.
 *   NEW-T76  a data: worker - classic, shared and module -
 *            fetches and statically imports through the
 *            proxy and runs.
 *   NEW-T77  a paint or audio worklet module's static
 *            import - same-origin, relative, blob: and data:
 *            entries, and an imported module's own import -
 *            loads through the proxy, never directly with
 *            the app origin or a proxied referer.
 *   NEW-T78  a module worker's cross-origin static import
 *            runs, dedicated, shared and blob: entries alike.
 *   NEW-T79  a permission element (camera, microphone,
 *            geolocation, usermedia) never stands in a proxied
 *            document, however it arrives - served markup,
 *            innerHTML and its kin, document.write, srcdoc,
 *            createElement, a template clone, execCommand
 *            insertHTML, a paste, an open or closed shadow
 *            tree, declarative or script-made - taken off
 *            synchronously as it is inserted, so it cannot
 *            take the browser's proxy-origin grant around the
 *            shell prompt, autolocate included; and a usemap
 *            property, an SVG href readback and a blob worker
 *            importScripts failure name the real address,
 *            never the proxied form.
 *   NEW-T80  a link, area or form in a declarative closed
 *            shadow tree cannot leave the shell tab: its
 *            target and formtarget stand _self in the raw
 *            tree, a download attribute stands taken off, an
 *            unknown-scheme or data: destination stands
 *            neutralised, and a modifier or middle click on
 *            it opens no real page, while an open or
 *            script-made closed tree keeps its shell tab.
 *            The allow-pointer-lock, allow-orientation-lock
 *            and allow-storage-access-by-user-activation
 *            sandbox tokens are enforced with the native
 *            error shapes, showModal standing as a browser
 *            leaves it; an external-scheme link's target is
 *            judged as the navigation it names, pop-up forms
 *            by allow-popups and _top / _parent by the
 *            top-navigation tokens, and a self hand-off by
 *            allow-top-navigation-to-custom-protocols or a
 *            token that makes it redundant; a background tab's print is
 *            suppressed and announced as a background dialog
 *            is, and a foreground print swaps link hrefs in
 *            open and script-made closed shadow trees too.
 *   NEW-T81  IdentityCredential.disconnect is refused without a
 *            prompt as the federated ceremony is, and
 *            preventSilentAccess resolves without touching the
 *            shared origin's mediation state; permissions.query
 *            answers denied for ambient-light-sensor and the
 *            shell's standing decision for the sync, storage,
 *            fetch and lock query names; a MathML href on a
 *            non-a element is planned as the link Firefox
 *            activates it as. No case reaches the fixture
 *            origin directly.
 *   NEW-T82  the streaming HTML insertion methods
 *            (streamHTMLUnsafe / streamAppendHTMLUnsafe on
 *            Element and ShadowRoot) stand absent, as in
 *            Firefox, so a page feature-detecting them falls
 *            back to the rewritten setHTMLUnsafe and no
 *            destination loads directly; a fullscreen request
 *            naming a keyboardLock enters fullscreen with
 *            the lock dropped and no shell prompt, the
 *            options member read once.
 *   NEW-T83  a named sandboxed frame inserted by
 *            execCommand('insertHTML') answers the facade
 *            under its name in the input handler and in the
 *            inserting script itself, so neither stored
 *            reference reads the child's document once it
 *            loads.
 *   NEW-T84  the shell's favicon fetch names the declaring
 *            document as its initiator, so it stands
 *            same-origin with the site's cookies, carrying
 *            no referrer.
 *   NEW-T85  a meta og:url / twitter:url address stands
 *            proxied raw and reads back real, as a meta media
 *            address does; the response-header denylist takes
 *            Accept-CH, Critical-CH, SourceMap, X-SourceMap,
 *            Server-Timing, the report-only COOP, COEP,
 *            Document-Policy and Permissions-Policy forms and
 *            Document-Isolation-Policy with its report-only
 *            form off a proxied answer with the policy
 *            headers, so no site header cross-origin isolates
 *            the proxied document.
 *   NEW-T86  the cookie-sync broadcast reaches no site script
 *            and no standalone internal page: an about:blank
 *            child (its container grabbed at once and after
 *            load alike), a srcdoc child and a blob: child
 *            hear no $controller$setCookie message - no
 *            HttpOnly value, no real address - when another
 *            site's fetch, a document.cookie write and a
 *            same-site fetch set cookies, and neither does a
 *            version page opened on its own; the about:blank
 *            child answers the service-worker facade as any
 *            proxied document does. Cookie sync itself
 *            stands: the document and the srcdoc child read
 *            the set cookies and a cookie another tab sets
 *            reaches both, the about:blank child reads the
 *            cookie standing when its frame was made (its
 *            jar is that copy and later settings do not
 *            reach it), and a controller init posted from
 *            the standalone page replaces no controller.
 *   NEW-T87  a pageswap activation names the real address on
 *            a same-site navigation and stands null across
 *            sites, as a browser leaves it, so the old page
 *            learns no proxied form and no destination.
 *   NEW-T88  a javascript: iframe or frame src - property,
 *            setAttribute in any scheme spelling the URL
 *            parser reads, innerHTML, a shadow tree, a
 *            DOMParser document adopted, a template clone,
 *            execCommand insertHTML, a srcdoc child and a
 *            frameset frame - stands taken off the element
 *            and runs nothing, the page reading its own
 *            address back; an object data and an embed src
 *            in that form load nothing the same way. An
 *            iframe allow list naming a real origin stands
 *            with that origin as 'src' in the raw attribute
 *            and reads back as written, however it was set.
 *            A permission element a script creates is
 *            taken off synchronously as it is inserted, so
 *            a same-task click or autolocate takes nothing
 *            and no prompt shows.
 *            No case reaches the fixture origin directly.
 *   NEW-T89  a blob module worker's relative static import
 *            resolves against the site the blob names - an
 *            existing module runs, a missing one fails
 *            through the proxy - and neither it nor a data:
 *            module worker's relative import failure leaves
 *            a later dedicated worker's or blob child
 *            document's dynamic import, or a later module
 *            worker's static import, loading the real
 *            address directly.
 *   NEW-T90  the beforeunload report the shell holds matches
 *            the handlers the tab's top document actually
 *            has: a capture registration stands through a
 *            bubble removal and leaves on its own removal, a
 *            once handler leaves after it fires and a once
 *            handler removed by its own identity never
 *            fires, a signal handler leaves on abort and an
 *            already-aborted signal registers nothing, a
 *            body attribute handler stands and leaves, a
 *            nested frame's handler is not reported, and
 *            delete / assignment / defineProperty on
 *            window.addEventListener, removeEventListener
 *            and onbeforeunload cannot drop the tracking
 *            (the three stand as locked own properties, the
 *            price recorded in the patch). The
 *            clipboardchange, XR devicechange and Bluetooth
 *            availabilitychanged events are held as the
 *            device connect events are, navigator.ink and
 *            navigator.virtualKeyboard stand removed, and
 *            permissions.query answers prompt for
 *            clipboard-write, as the worker form does.
 *   NEW-T91  a listener registration keeps the browser's
 *            (type, listener, capture) identity through the
 *            event wrapper - a duplicate add, a differing
 *            passive or once included, fires once, a removal
 *            naming the other capture removes nothing, and a
 *            once or signal registration leaves no stale
 *            entry behind - in the page, on a PermissionStatus
 *            facade (whose onchange stands null) and inside
 *            dedicated and shared workers, whose performance
 *            entries name the site on the toJSON route too; a
 *            duplicate beforeunload registration fires and
 *            reports once, a signal handler aborted and
 *            registered again is a fresh entry, the
 *            onbeforeunload handler stands registered
 *            natively and a body attribute handler reads back
 *            through it; a cross-origin frame facade, a
 *            window.open handle and an opener facade carry no
 *            readable real origin and stand in the
 *            cross-origin shape, an exact targetOrigin still
 *            delivering both ways and another origin not; an
 *            AudioContext sinkId this document never handed
 *            out is refused as setSinkId refuses it; and
 *            unregisterProtocolHandler is judged as
 *            registerProtocolHandler is.
 *   NEW-T93  a mediaDevices devicechange is held until the
 *            device list's document allowance stands and
 *            reaches the page after it; a synthetic
 *            gamepadconnected with no gamepad present is held
 *            and asks for nothing; a watchPosition timeout
 *            covers the wait for the shell, the denial after
 *            it standing as a second error; a PermissionStatus
 *            facade follows a shell decision for its feature
 *            in this document, change event included; a
 *            PaymentRequest detail is snapshotted whatever
 *            Symbol.hasInstance, then or prototype the page
 *            gives it, so a URL-form modifier's host is named
 *            in the prompt or the modifier never reaches the
 *            native request; and a background tab's dialog
 *            stands suppressed under a document.hidden the
 *            page defines.
 *   NEW-T97  a replaced Promise cannot forge a permission
 *            decision (PERM-T29); an execCommand rewrite that
 *            meets a throwing createElement / getSelection
 *            never re-runs the original command with the real
 *            address; a named cross-site iframe inserted from
 *            a custom-element reaction answers the judged
 *            facade in the same task and through a saved
 *            reference; a link or form whose planning meets a
 *            throwing own localName, and a detached link
 *            claiming isConnected, open shell tabs, never a
 *            real page; a permission element with a spoofed
 *            localName and a no-op remove is still taken off;
 *            a worker transport token is not handed to a
 *            replaced Worker / MessagePort postMessage; and a
 *            dictionary member getter is read once. No case
 *            reaches the fixture origin directly.
 *   NEW-T100  a style declaration's methods run on the
 *            declaration (inline, computed, rule and SVG,
 *            extracted included); a sandboxed frame's tokens
 *            stand collected whatever getAttribute /
 *            hasAttribute the parent page replaced them with,
 *            so its pop-up stays blocked; a split Typed OM
 *            address is still refused after the page deletes
 *            CSSVariableReferenceValue; an embed load's
 *            internal fetch is not handed to a fetch the page
 *            replaced; and an escaped CSS address is judged
 *            under a replaced parseInt. No case reaches the
 *            fixture origin directly.
 *   NEW-T102  a download, embed and object load whose fetch
 *            answers non-OK report the failure - the download
 *            toast, an error event on each element - with no
 *            unhandled rejection standing, and a failed
 *            media-session artwork fetch drops the artwork
 *            without standing in the way of setting it again.
 *            No case reaches the fixture origin directly.
 *   NEW-T103  a deeply nested cssText assignment overflows
 *            synchronously on the assignment's own stack, as a
 *            background assignment of the same value does,
 *            storing nothing and leaving the tab alive, while
 *            an ordinary cssText address loads through the
 *            proxy and reads back real; a Notification whose
 *            icon, body or action icon cannot convert to a
 *            string throws from the constructor as natively;
 *            and a dragstart whose page handler replaced
 *            clearData with a throwing stand-in still loses
 *            its DownloadURL entry. No case reaches the
 *            fixture origin directly.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureServers } from '../support/ensure-servers.mjs';
import {
  browserEngineName,
  launchBrowserStrictCsp,
  withBrowser,
} from '../support/browser.mjs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  frameOf,
  guardPageErrors,
  openShell,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  waitForTabTitle,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';
import {
  assertNoDirect,
  atUrl,
  focusEditorEnd,
  makeEditor,
  rawAttrEntries,
  watchDirect,
} from '../support/proxy-behaviour.mjs';
import {
  decide,
  expectApi,
  FAKE_MEDIA,
  promptVisible,
} from '../support/permission-dialog.mjs';

describe('proxied-page behaviour', () => {
  it('NEW-T67: Attr and Text textContent, javascript: URLs and canvas filter stay rewritten', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T67', page, async () => {
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(fixtureBase)) direct.push(req.url());
        });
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
          assert.equal(out.vibrate, 'function',
            'navigator.vibrate stands ungated');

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
          await page.waitForTimeout(500);
          const pasted = await frame.evaluate(() => {
            const ed = document.getElementById('ff-paste-ed');
            return {
              fencedframe: !!ed.querySelector('fencedframe'),
              text: ed.textContent,
            };
          });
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
          await page.waitForTimeout(300);
          const raw = await rawAttrEntries(page, context);
          if (!raw) return null;
          return raw.filter((item) =>
            item.attrs.id === id || item.attrs.id === id + '-a');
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
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(otherBase) ||
              req.url().startsWith(fixtureBase)) direct.push(req.url());
        });
        const headers = async () =>
          (await (await fetch(fixtureBase + '/compat-state')).json()).headers;
        const cases = async () => (await headers()).map((h) =>
          h.path.split('case=')[1]);
        await fetch(fixtureBase + '/compat-reset');
        await typeAddress(page, fixtureBase + '/data-frame-page');
        await page.waitForTimeout(2000);
        let seen = await cases();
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
        await page.waitForTimeout(1500);
        seen = await cases();
        assert.ok(seen.includes('data-frame-img'),
          'a frame data: document loads through the proxy: ' + seen);
        await fetch(fixtureBase + '/compat-reset');
        await typeAddress(page, fixtureBase + '/child-location-page');
        await page.waitForTimeout(2000);
        seen = await cases();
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
        await page.waitForTimeout(1500);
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

  it('NEW-T76: data: workers fetch and import through the proxy', async () => {
    await withShellTest({ loadPath: '/p3' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T76', page, async () => {
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(otherBase) ||
              req.url().startsWith(fixtureBase)) direct.push(req.url());
        });
        await fetch(fixtureBase + '/compat-reset');
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (other) => {
          const run = (make, shared) => new Promise((res) => {
            const w = make();
            const port = shared ? w.port : w;
            if (shared) port.start();
            port.onmessage = (e) => res(e.data);
            w.onerror = (e) => res('error:' + e.message);
            setTimeout(() => res('timeout'), 5000);
          });
          const classic = await run(() => new Worker(
            'data:text/javascript,fetch("' + other +
            '/compat-headers?case=data-worker-fetch")' +
            '.then((r) => postMessage("classic:" + r.status))' +
            '.catch((e) => postMessage("classic-err:" + e.message))'));
          const shared = await run(() => new SharedWorker(
            'data:text/javascript,onconnect=(e)=>{const p=e.ports[0];' +
            'p.start();fetch("' + other +
            '/compat-headers?case=data-shared-fetch")' +
            '.then((r) => p.postMessage("shared:" + r.status))' +
            '.catch((err) => p.postMessage("shared-err:" +' +
            ' err.message));}'), true);
          const mod = await run(() => new Worker(
            'data:text/javascript,import "' + other +
            '/compat-headers?case=script-data-module-import";' +
            'postMessage("module:ran")', { type: 'module' }));
          return { classic, shared, mod };
        }, otherBase);
        assert.equal(out.classic, 'classic:200',
          'a classic data: worker fetches through the proxy');
        assert.equal(out.shared, 'shared:200',
          'a shared data: worker fetches through the proxy');
        assert.equal(out.mod, 'module:ran',
          'a module data: worker statically imports through ' +
          'the proxy and runs');
        const seen = (await (await fetch(
          fixtureBase + '/compat-state')).json()).headers;
        for (const label of ['data-worker-fetch', 'data-shared-fetch',
            'script-data-module-import']) {
          const hit = seen.find((h) => h.path.includes('case=' + label));
          assert.ok(hit, label + ' reached the fixture');
          assert.ok(hit.origin === null || hit.origin === 'null',
            label + ' carries an opaque origin, not the app ' +
            'origin: ' + JSON.stringify(hit));
        }
        await assertNoDirect(direct, 600,
          'no NEW-T76 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T77: worklet static imports load through the proxy', async () => {
    await withShellTest({ loadPath: '/p3' },
      async (page, { fixtureBase, appBase }) => {
        await withFailureArtifacts('NEW-T77', page, async () => {
          const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
          await fetch(fixtureBase + '/compat-reset');
          const frame = await activeFrame(page);
          const out = await frame.evaluate(
            async ([fixture, other]) => {
              const res = {};
              const paint = async (label, url) => {
                if (!window.CSS || !CSS.paintWorklet) return;
                try {
                  await CSS.paintWorklet.addModule(url);
                  res[label] = 'loaded';
                } catch (e) { res[label] = e.name + ': ' + e.message; }
              };
              const audio = async (label, url) => {
                try {
                  const ctx = new OfflineAudioContext(1, 128, 44100);
                  await ctx.audioWorklet.addModule(url);
                  res[label] = 'loaded';
                } catch (e) { res[label] = e.name + ': ' + e.message; }
              };
              await paint('paintSame', '/paint-worklet-import.js');
              await paint('paintRel', '/paint-worklet-rel.js');
              await paint('paintBlob', URL.createObjectURL(new Blob([
                'import "' + other +
                  '/compat-headers?case=script-wl-blob";' +
                  'registerPaint("p-blob", class { paint() {} });',
              ], { type: 'text/javascript' })));
              await paint('paintData',
                'data:text/javascript,import "' + other +
                '/compat-headers?case=script-wl-data";' +
                'registerPaint("p-data", class { paint() {} });');
              await paint('paintNested', URL.createObjectURL(new Blob([
                'import "' + fixture + '/nested-import-module.js";' +
                  'registerPaint("p-nested", class { paint() {} });',
              ], { type: 'text/javascript' })));
              await audio('audioSame', '/audio-worklet-import.js');
              await audio('audioBlob', URL.createObjectURL(new Blob([
                'import "' + other +
                  '/compat-headers?case=script-wl-audio-blob";' +
                  'registerProcessor("a-blob", class extends' +
                  ' AudioWorkletProcessor' +
                  ' { process() { return true; } });',
              ], { type: 'text/javascript' })));
              await audio('audioData',
                'data:text/javascript,import "' + other +
                '/compat-headers?case=script-wl-audio-data";' +
                'registerProcessor("a-data", class extends' +
                ' AudioWorkletProcessor' +
                ' { process() { return true; } });');
              return res;
            }, [fixtureBase, otherBase]);
          // The expected labels stand by engine, not by what
          // came back: paint() leaves its labels unset where
          // CSS.paintWorklet is missing, and judging only the
          // labels present would pass the paint half unseen
          // on an engine that should have it. Chromium has
          // paintWorklet; Firefox does not, so there the paint
          // labels are expected absent and the audio ones
          // still stand.
          const paintExpected = browserEngineName() === 'chromium';
          assert.deepEqual(Object.keys(out).sort(), [
            ...(paintExpected
              ? ['paintSame', 'paintRel', 'paintBlob', 'paintData',
                'paintNested']
              : []),
            'audioSame', 'audioBlob', 'audioData',
          ].sort(), 'every expected worklet label reported');
          for (const [label, value] of Object.entries(out)) {
            assert.equal(value, 'loaded',
              label + ' worklet module loads: ' + value);
          }
          const seen = (await (await fetch(
            fixtureBase + '/compat-state')).json()).headers;
          const labels = ['script-paint-worklet-import', 'script-wl-rel',
            'script-wl-blob', 'script-wl-data',
            'script-wl-nested-inner', 'script-audio-worklet-import',
            'script-wl-audio-blob', 'script-wl-audio-data'];
          for (const label of labels) {
            if (!paintExpected &&
                !['script-audio-worklet-import', 'script-wl-audio-blob',
                  'script-wl-audio-data'].includes(label)) continue;
            const hit = seen.find((h) => h.path.includes('case=' + label));
            assert.ok(hit, label + ' reached the fixture');
            assert.notEqual(hit.origin, new URL(appBase).origin,
              label + ' does not arrive from the app origin: ' +
              JSON.stringify(hit));
            assert.ok(!hit.referer ||
              !hit.referer.startsWith(appBase),
              label + ' names no proxied referer: ' +
              JSON.stringify(hit));
          }
        });
      });
  });

  it('NEW-T78: module worker cross-origin static imports run', async () => {
    await withShellTest({ loadPath: '/p3' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T78', page, async () => {
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(otherBase) ||
              req.url().startsWith(fixtureBase)) direct.push(req.url());
        });
        await fetch(fixtureBase + '/compat-reset');
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (other) => {
          const run = (make, shared) => new Promise((res) => {
            const w = make();
            const port = shared ? w.port : w;
            if (shared) port.start();
            port.onmessage = (e) => res(e.data);
            w.onerror = (e) => res('error:' + e.message +
              ' file=' + e.filename);
            setTimeout(() => res('timeout'), 5000);
          });
          const dedicated = await run(() => new Worker(
            '/module-worker-cross.js', { type: 'module' }));
          const shared = await run(() => new SharedWorker(
            '/module-worker-cross.js', { type: 'module' }), true);
          const blob = await run(() => new Worker(
            URL.createObjectURL(new Blob([
              'import "' + other +
                '/compat-headers?case=script-blob-module-import";' +
                'postMessage("blob-module:ran:" + location.href);',
            ], { type: 'text/javascript' })), { type: 'module' }));
          return { dedicated, shared, blob };
        }, otherBase);
        assert.ok(out.dedicated.startsWith('cross-module-ran:'),
          'a dedicated module worker runs after a cross-origin ' +
          'static import: ' + out.dedicated);
        assert.ok(out.dedicated.includes('/module-worker-cross.js'),
          'its location names the real worker address: ' +
          out.dedicated);
        assert.ok(out.shared.startsWith('cross-shared-ran:'),
          'a shared module worker runs after a cross-origin ' +
          'static import: ' + out.shared);
        assert.ok(out.blob.startsWith('blob-module:ran:blob:'),
          'a blob module worker runs after a cross-origin ' +
          'static import: ' + out.blob);
        await assertNoDirect(direct, 600,
          'no NEW-T78 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T79: permission elements never stand in a proxied document', async () => {
    await withShellTest({
      loadPath: '/permission-elements',
      browserArgs: FAKE_MEDIA,
      /* The blob worker's importScripts failure below is
       * reported by the browser as a page error as well as
       * the error event the test reads. */
      allowPageErrors: ["Failed to execute 'importScripts'"],
      contextOptions: {
        permissions: ['camera', 'microphone', 'geolocation'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { appBase, fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T79', page, async () => {
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const tags = 'camera,microphone,geolocation,usermedia';
          const count = (root) => root.querySelectorAll(tags).length;

          /* Served markup, declarative shadow trees included.
           * The browser holds camera, microphone and location
           * granted for the proxy origin, so a standing element
           * - the autolocate one above all - takes the grant
           * with no shell prompt. */
          await wait(600);
          res.served = count(document);
          const openHost = document.getElementById('pe-open-host');
          res.servedOpen = openHost && openHost.shadowRoot
            ? count(openHost.shadowRoot) : 'no-root';

          /* Markup routes: bare and attributed forms alike. */
          const holder = document.createElement('div');
          document.body.append(holder);
          holder.innerHTML = '<camera></camera>' +
            '<geolocation autolocate></geolocation>' +
            '<microphone id="pe-inner-mic"></microphone>' +
            '<usermedia></usermedia>';
          res.innerHtml = count(holder);
          holder.insertAdjacentHTML('beforeend',
            '<camera id="pe-adjacent"></camera>');
          res.adjacent = count(holder);
          const unsafe = document.createElement('div');
          document.body.append(unsafe);
          if (unsafe.setHTMLUnsafe) {
            unsafe.setHTMLUnsafe('<geolocation autolocate>' +
              '</geolocation>');
            res.setHtmlUnsafe = count(unsafe);
          }
          const parsed = new DOMParser().parseFromString(
            '<camera></camera><geolocation autolocate>' +
            '</geolocation>', 'text/html');
          res.parsed = count(parsed);
          const xParsed = new DOMParser().parseFromString(
            '<html xmlns="http://www.w3.org/1999/xhtml"><body>' +
            '<camera/><geolocation autolocate="autolocate"/>' +
            '</body></html>', 'application/xhtml+xml');
          res.xParsed = count(xParsed);
          const tpl = document.createElement('template');
          tpl.innerHTML = '<camera id="pe-template"></camera>';
          res.templateContent = count(tpl.content);
          /* A permission element built into template content
           * by script, cloned and inserted as a fragment. */
          const tplMade = document.createElement('template');
          tplMade.content.append(document.createElement('camera'));
          const clone = tplMade.content.cloneNode(true);
          const clonedEl = clone.firstElementChild;
          document.body.append(clone);
          await wait(300);
          res.templateClone = clonedEl
            ? clonedEl.isConnected : false;

          /* A srcdoc document and a document.write document. */
          const srcdocFrame = document.createElement('iframe');
          srcdocFrame.srcdoc = '<camera></camera>' +
            '<geolocation autolocate></geolocation>';
          document.body.append(srcdocFrame);
          await wait(600);
          res.srcdoc = srcdocFrame.contentDocument
            ? count(srcdocFrame.contentDocument) : 'no-doc';
          srcdocFrame.remove();
          const writeFrame = document.createElement('iframe');
          writeFrame.src = '/p3';
          document.body.append(writeFrame);
          await wait(600);
          const writeDoc = writeFrame.contentDocument;
          if (writeDoc) {
            writeDoc.open();
            writeDoc.write('<camera></camera>' +
              '<geolocation autolocate></geolocation>');
            writeDoc.close();
            await wait(300);
            res.written = count(writeDoc);
          } else {
            res.written = 'no-doc';
          }
          writeFrame.remove();

          /* createElement, in the document and in shadow trees
           * the page makes. The autolocate element reports any
           * location event it fires before it goes. */
          res.created = {};
          for (const tag of ['camera', 'microphone',
            'geolocation', 'usermedia']) {
            const el = document.createElement(tag);
            if (tag === 'geolocation') {
              el.setAttribute('autolocate', '');
              res.geoEvents = [];
              for (const type of ['location', 'locationerror',
                'promptaction', 'promptdismiss']) {
                el.addEventListener(type, (ev) => {
                  res.geoEvents.push(type + ':' +
                    (ev.position ? 'position' : ''));
                });
              }
            }
            document.body.append(el);
            await wait(250);
            res.created[tag] = el.isConnected;
          }
          /* A synthetic click in the same task that inserts
           * the element, before the observer can report it,
           * and autolocate named after insertion likewise. */
          res.syntheticEvents = [];
          const synthetic = document.createElement('camera');
          for (const type of ['stream', 'promptaction',
            'promptdismiss']) {
            synthetic.addEventListener(type, () => {
              res.syntheticEvents.push(type);
            });
          }
          document.body.append(synthetic);
          synthetic.click();
          const lateGeo = document.createElement('geolocation');
          for (const type of ['location', 'locationerror']) {
            lateGeo.addEventListener(type, (ev) => {
              res.syntheticEvents.push(type + ':' +
                (ev.position ? 'position' : ''));
            });
          }
          document.body.append(lateGeo);
          lateGeo.setAttribute('autolocate', '');
          await wait(400);
          res.syntheticConnected = synthetic.isConnected;
          res.lateGeoConnected = lateGeo.isConnected;
          const nsEl = document.createElementNS(
            'http://www.w3.org/1999/xhtml', 'camera');
          document.body.append(nsEl);
          await wait(250);
          res.createdNs = nsEl.isConnected;
          const detached = document.createElement('geolocation');
          detached.setAttribute('autolocate', '');
          const detachedClone = detached.cloneNode(true);
          document.body.append(detachedClone);
          await wait(250);
          res.createdClone = detachedClone.isConnected;

          const openMade = document.createElement('div');
          document.body.append(openMade);
          const openRoot = openMade.attachShadow({ mode: 'open' });
          openRoot.innerHTML = '<camera></camera>';
          const openCreated = document.createElement('microphone');
          openRoot.append(openCreated);
          await wait(250);
          res.openMade = count(openRoot);
          const closedMade = document.createElement('div');
          document.body.append(closedMade);
          const closedRoot = closedMade.attachShadow(
            { mode: 'closed' });
          closedRoot.innerHTML =
            '<geolocation autolocate></geolocation>';
          const closedCreated = document.createElement('camera');
          closedRoot.append(closedCreated);
          await wait(250);
          res.closedMade = count(closedRoot);

          /* execCommand insertHTML. */
          const ed = document.createElement('div');
          ed.id = 'pe-editor';
          ed.contentEditable = 'true';
          ed.textContent = 'start ';
          document.body.append(ed);
          ed.focus();
          const sel = getSelection();
          sel.selectAllChildren(ed);
          sel.collapseToEnd();
          document.execCommand('insertHTML', false,
            '<geolocation autolocate></geolocation><camera>' +
            '</camera>');
          await wait(250);
          res.execHtml = count(ed);

          /* usemap reads back as written, property and
           * attribute alike, however it was set. */
          const img = document.createElement('img');
          document.body.append(img);
          img.setAttribute('usemap', fixture + '/pe-map');
          await wait(300);
          res.imgUseMapAttr = img.getAttribute('usemap');
          res.imgUseMapProp = img.useMap;
          img.useMap = fixture + '/pe-map-prop';
          await wait(300);
          res.imgUseMapPropSet = img.useMap;
          res.imgUseMapAttrSet = img.getAttribute('usemap');
          const object = document.createElement('object');
          document.body.append(object);
          object.setAttribute('usemap', fixture + '/pe-obj-map');
          await wait(300);
          res.objectUseMapAttr = object.getAttribute('usemap');
          res.objectUseMapProp = object.useMap;

          /* An SVG href set through baseVal or setAttributeNS
           * reads back as written through getAttribute and
           * getAttributeNS. */
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          const svgImage = document.createElementNS(
            'http://www.w3.org/2000/svg', 'image');
          const svgA = document.createElementNS(
            'http://www.w3.org/2000/svg', 'a');
          svg.append(svgImage, svgA);
          document.body.append(svg);
          svgImage.href.baseVal = fixture + '/pe-svg.png';
          res.svgImageAttr = svgImage.getAttribute('href');
          res.svgImageBaseVal = svgImage.href.baseVal;
          svgA.href.baseVal = fixture + '/pe-svg-link';
          res.svgAAttr = svgA.getAttribute('href');
          const xlink = 'http://www.w3.org/1999/xlink';
          svgImage.setAttributeNS(xlink, 'xlink:href',
            fixture + '/pe-svg-xlink.png');
          res.svgXlinkNs = svgImage.getAttributeNS(xlink, 'href');
          res.svgXlinkAttr = svgImage.getAttribute('xlink:href');

          /* A blob worker whose importScripts fails names the
           * real address in its error message and filename. */
          res.workerError = await new Promise((resolve) => {
            const worker = new Worker(URL.createObjectURL(
              new Blob(['importScripts("' + fixture +
                '/pe-no-such-import.js");'],
              { type: 'text/javascript' })));
            worker.onerror = (ev) => resolve({
              message: ev.message || '',
              filename: ev.filename || '',
            });
            setTimeout(() => resolve({ message: 'timeout',
              filename: '' }), 5000);
          });
          return res;
        }, fixtureBase);

        assert.equal(out.served, 0,
          'no permission element stands in served markup');
        assert.equal(out.servedOpen, 0,
          'none stands in a declarative open shadow tree');
        assert.equal(out.innerHtml, 0, 'none from innerHTML');
        assert.equal(out.adjacent, 0,
          'none from insertAdjacentHTML');
        if (out.setHtmlUnsafe !== undefined) {
          assert.equal(out.setHtmlUnsafe, 0,
            'none from setHTMLUnsafe');
        }
        assert.equal(out.parsed, 0, 'none in a DOMParser document');
        assert.equal(out.xParsed, 0,
          'none in a DOMParser XHTML document');
        assert.equal(out.templateContent, 0,
          'none in template content');
        assert.equal(out.templateClone, false,
          'a template clone does not stand');
        assert.equal(out.srcdoc, 0, 'none in a srcdoc document');
        assert.equal(out.written, 0,
          'none in a document.write document');
        for (const [tag, connected] of Object.entries(out.created)) {
          assert.equal(connected, false,
            'a created <' + tag + '> does not stand');
        }
        assert.deepEqual(out.geoEvents, [],
          'an autolocate element fires no location event: ' +
          out.geoEvents);
        assert.deepEqual(out.syntheticEvents, [],
          'a synthetic click and a late autolocate take ' +
          'nothing: ' + out.syntheticEvents);
        assert.equal(out.syntheticConnected, false,
          'the synthetically clicked camera does not stand');
        assert.equal(out.lateGeoConnected, false,
          'the late-autolocate geolocation does not stand');
        assert.equal(out.createdNs, false,
          'a created XHTML-namespace camera does not stand');
        assert.equal(out.createdClone, false,
          'a clone of a created geolocation does not stand');
        assert.equal(out.openMade, 0,
          'none in a script-made open shadow tree');
        assert.equal(out.closedMade, 0,
          'none in a script-made closed shadow tree');
        assert.equal(out.execHtml, 0,
          'none from execCommand insertHTML');
        assert.equal(await promptVisible(page), false,
          'no shell prompt was shown for any of it');

        /* A pasted permission element comes off whole, as a
         * pasted embed does; the text beside it stands. */
        await context.grantPermissions(
          ['clipboard-read', 'clipboard-write'],
          { origin: appBase });
        await makeEditor(frame, 'pe-paste-ed', 'start ',
          '__pePasteLog');
        await page.evaluate(async () => {
          const html = '<p>pasted</p>' +
            '<geolocation autolocate></geolocation>' +
            '<camera></camera>';
          await navigator.clipboard.write([new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob(['pasted'],
              { type: 'text/plain' }),
          })]);
        });
        await focusEditorEnd(frame, 'pe-paste-ed');
        await page.keyboard.press('Control+v');
        await page.waitForTimeout(500);
        const pasted = await frame.evaluate(() => {
          const ed = document.getElementById('pe-paste-ed');
          return {
            count: ed.querySelectorAll(
              'camera,microphone,geolocation,usermedia').length,
            text: ed.textContent,
          };
        });
        assert.equal(pasted.count, 0,
          'a pasted permission element comes off: ' + pasted.text);
        assert.ok(pasted.text.includes('pasted'),
          'the pasted text stands: ' + pasted.text);

        /* The raw tree, declarative closed shadow included:
         * no served permission element stands anywhere in it,
         * by the ids the fixture gave them. */
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          const standing = raw.filter((item) => item.attrs.id &&
            item.attrs.id.startsWith('pe-') &&
            item.attrs.id !== 'pe-open-host' &&
            item.attrs.id !== 'pe-closed-host' &&
            item.attrs.id !== 'pe-editor' &&
            item.attrs.id !== 'pe-paste-ed');
          assert.deepEqual(standing, [],
            'no permission element stands in the raw tree: ' +
            JSON.stringify(standing));
        }

        assert.equal(out.imgUseMapAttr, fixtureBase + '/pe-map');
        assert.equal(out.imgUseMapProp, fixtureBase + '/pe-map',
          'img.useMap reads back as written');
        assert.equal(out.imgUseMapPropSet,
          fixtureBase + '/pe-map-prop',
          'img.useMap set by property reads back as written');
        assert.equal(out.imgUseMapAttrSet,
          fixtureBase + '/pe-map-prop');
        assert.equal(out.objectUseMapAttr,
          fixtureBase + '/pe-obj-map');
        assert.equal(out.objectUseMapProp,
          fixtureBase + '/pe-obj-map',
          'object.useMap reads back as written');
        assert.equal(out.svgImageAttr, fixtureBase + '/pe-svg.png',
          'an SVG image href set by baseVal reads back real');
        assert.equal(out.svgImageBaseVal,
          fixtureBase + '/pe-svg.png');
        assert.equal(out.svgAAttr, fixtureBase + '/pe-svg-link',
          'an SVG a href set by baseVal reads back real');
        assert.equal(out.svgXlinkNs,
          fixtureBase + '/pe-svg-xlink.png',
          'getAttributeNS reads the xlink:href back real');
        assert.equal(out.svgXlinkAttr,
          fixtureBase + '/pe-svg-xlink.png');
        assert.ok(!out.workerError.message.includes('/sj/'),
          'the worker error message names no proxied form: ' +
          out.workerError.message);
        assert.ok(out.workerError.message.includes(
          fixtureBase + '/pe-no-such-import.js'),
          'the worker error message names the real address: ' +
          out.workerError.message);
        assert.ok(!out.workerError.filename.includes('/sj/'),
          'the worker error filename names no proxied form: ' +
          out.workerError.filename);
      });
    });
  });

  it('NEW-T80: declarative closed shadow links, sandbox tokens and background print', async () => {
    await withShellTest({
      loadPath: '/closed-shadow-links',
    }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      const downloads = [];
      page.on('download', (download) => {
        downloads.push(download.suggestedFilename());
      });
      const mailtoAttempts = [];
      page.on('requestfailed', (request) => {
        if (request.url().startsWith('mailto:')) {
          mailtoAttempts.push(request.url());
        }
      });
      await withFailureArtifacts('NEW-T80', page, async () => {
        const reloadLinks = async () => {
          await typeAddress(page, fixtureBase + '/closed-shadow-links');
          await waitForTabTitle(page, 'Closed Shadow Links');
          return activeFrame(page);
        };
        let frame = await activeFrame(page);

        /* The raw tree, declarative closed shadow included:
         * no destination there names another browsing
         * context, a download, or a scheme the click
         * planning cannot judge, because no click planning
         * can reach into that tree. The open tree beside
         * them keeps its target: its clicks are planned. */
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          const inside = (hostId, pred) => raw.find((item) =>
            item.ancestors.includes(hostId) && pred(item.attrs));
          const linkIn = (hostId) => inside(hostId,
            (attrs) => attrs.href !== undefined);
          for (const hostId of ['cs-blank-host', 'cs-top-host',
            'cs-plain-host', 'cs-download-host']) {
            const link = linkIn(hostId);
            assert.ok(link, 'a link stands in ' + hostId);
            assert.equal(link.attrs.target, '_self',
              hostId + ' link target stands _self: ' +
              JSON.stringify(link.attrs));
          }
          assert.equal(
            linkIn('cs-download-host').attrs.download, undefined,
            'the download attribute stands taken off');
          for (const hostId of ['cs-external-host', 'cs-data-host']) {
            assert.equal(linkIn(hostId).attrs.href,
              'javascript:void(0)',
              hostId + ' href stands neutralised');
          }
          const area = inside('cs-area-host',
            (attrs) => attrs.coords !== undefined);
          assert.ok(area, 'an area stands in cs-area-host');
          assert.equal(area.attrs.target, '_self',
            'the area target stands _self');
          const form = inside('cs-form-host',
            (attrs) => attrs.method !== undefined);
          assert.equal(form.attrs.target, '_self',
            'the form target stands _self');
          const submitter = inside('cs-formtarget-host',
            (attrs) => attrs.formtarget !== undefined);
          assert.ok(submitter, 'a formtarget stands in the raw tree');
          assert.equal(submitter.attrs.formtarget, '_self',
            'the formtarget stands _self');
          const externalForm = inside('cs-form-external-host',
            (attrs) => attrs.action !== undefined);
          assert.equal(externalForm.attrs.action,
            'javascript:void(0)',
            'the external form action stands neutralised');
          assert.equal(linkIn('cs-open-host').attrs.target, '_blank',
            'the open tree link keeps its target');
        }

        /* Each closed-tree control, clicked: the tab itself
         * navigates, no shell tab and no real page opens. */
        const clickStaysInTab = async (selector, url, options) => {
          frame = await reloadLinks();
          await frame.click(selector, options);
          if (url) await atUrl(page, fixtureBase + url);
          await assertStable(async () => (await tabsInfo(page)).length, {
            windowMs: 400,
            expected: 1,
            message: selector + ' opens no shell tab',
          });
          assert.equal(realPageOpened, false,
            selector + ' opens no real page');
        };
        await clickStaysInTab('#cs-blank-host', '/p3');
        await clickStaysInTab('#cs-top-host', '/p3');
        await clickStaysInTab('#cs-plain-host', '/p2');
        await clickStaysInTab('#cs-download-host', '/p3');
        assert.deepEqual(downloads, [],
          'the closed-tree download link downloads nothing');
        await clickStaysInTab('#cs-area-host', '/p3');
        await clickStaysInTab('#cs-form-host', '/post');
        await clickStaysInTab('#cs-formtarget-host', '/post');

        /* An unknown scheme and a data: destination in the
         * closed tree go nowhere and ask nothing. */
        frame = await reloadLinks();
        await frame.click('#cs-external-host');
        await frame.click('#cs-data-host');
        await frame.click('#cs-form-external-host');
        await assertStable(async () => (await tabsInfo(page))[0].url, {
          windowMs: 400,
          expected: fixtureBase + '/closed-shadow-links',
          message: 'external and data: destinations stay put',
        });
        const toasts = await page.ui.textContent('#toasts');
        assert.ok(!toasts.includes('yoroxytest'),
          'no external-scheme confirmation is asked: ' + toasts);
        assert.equal(realPageOpened, false,
          'no real page opened for an external scheme');

        /* A modifier or middle click names a new context
         * whatever target stands; with no link the planning
         * can reach, the click is swallowed rather than
         * handed to the browser. */
        await frame.click('#cs-plain-host',
          { modifiers: ['Control'] });
        await frame.click('#cs-plain-host',
          { modifiers: ['Shift'] });
        await frame.click('#cs-blank-host', { button: 'middle' });
        await frame.click('#cs-form-host',
          { modifiers: ['Control'] });
        await assertStable(async () => (await tabsInfo(page))[0].url, {
          windowMs: 400,
          expected: fixtureBase + '/closed-shadow-links',
          message: 'modifier clicks in the closed tree stay put',
        });
        assert.equal((await tabsInfo(page)).length, 1,
          'modifier clicks open no shell tab');
        assert.equal(realPageOpened, false,
          'modifier clicks open no real page');

        /* The controls: an open declarative tree and a
         * script-made closed tree keep their shell tab. */
        await frame.click('#cs-open-host');
        await waitForTabCount(page, 2);
        await atUrl(page, fixtureBase + '/p3');
        await page.click('.tab:nth-child(1)');
        frame = await reloadLinks();
        await frame.evaluate(() => {
          const host = document.getElementById('cs-made-host');
          const root = host.attachShadow({ mode: 'closed' });
          root.innerHTML = '<a href="/p3" target="_blank" ' +
            'style="display:block;height:44px">made blank</a>';
        });
        await frame.click('#cs-made-host');
        await waitForTabCount(page, 3);
        await atUrl(page, fixtureBase + '/p3');
        assert.equal(realPageOpened, false,
          'the controls open shell tabs, never real pages');
        await page.click('.tab:nth-child(1)');

        /* Sandbox tokens: pointer lock, orientation lock
         * and storage access refuse as a browser refuses
         * them without their tokens, and no shell prompt is
         * asked for a request the sandbox already refuses.
         * showModal opens either way, as a browser leaves
         * it: allow-modals does not govern <dialog>. */
        await typeAddress(page, fixtureBase + '/sandbox-tokens-frame');
        await waitForTabTitle(page, 'Sandbox Tokens Frame');
        frame = await activeFrame(page);
        const inners = frame.childFrames();
        assert.equal(inners.length, 2, 'both token frames stand');
        for (const inner of inners) {
          await inner.waitForFunction(
            () => document.title === 'Sandbox Tokens Inner',
            null, { timeout: 15000, polling: 100 });
        }
        await inners[0].click('#probe');
        await inners[0].waitForFunction(
          () => window.__probeResult !== undefined,
          null, { timeout: 15000, polling: 100 });
        const noTokens = await inners[0].evaluate(
          () => window.__probeResult);
        const noTokenPrompt = await promptVisible(page);
        if (noTokenPrompt) await decide(page, 'block');
        assert.equal(noTokens.pointerLock,
          'SecurityError: Failed to execute ' +
          "'requestPointerLock' on 'Element': Blocked pointer " +
          "lock on an element because the element's frame is " +
          "sandboxed and the 'allow-pointer-lock' permission " +
          'is not set.',
          'pointer lock refuses under the sandbox');
        assert.ok(noTokens.pointerLockErrors >= 1,
          'a pointerlockerror event fires');
        assert.match(noTokens.orientationInvalid,
          /^TypeError: .*not a valid enum value of type OrientationLockType\.$/,
          'an invalid orientation value refuses as conversion');
        assert.equal(noTokens.orientation,
          'SecurityError: Failed to execute ' +
          "'lock' on 'ScreenOrientation': The window is " +
          "sandboxed and lacks the 'allow-orientation-lock' flag.",
          'orientation lock refuses under the sandbox');
        assert.equal(noTokens.requestStorageAccess,
          'NotAllowedError: requestStorageAccess not allowed',
          'storage access refuses under the sandbox');
        assert.equal(noTokenPrompt, false,
          'no shell prompt for a sandbox-refused request');
        assert.equal(noTokens.showModal, 'true',
          'showModal opens without allow-modals, as natively');
        assert.deepEqual(noTokens.printEvents, [],
          'print stands suppressed without allow-modals');

        await inners[1].click('#probe');
        await decide(page, 'block');
        await inners[1].waitForFunction(
          () => window.__probeResult !== undefined,
          null, { timeout: 15000, polling: 100 });
        const allTokens = await inners[1].evaluate(
          () => window.__probeResult);
        assert.ok(!allTokens.pointerLock.includes('allow-pointer-lock'),
          'pointer lock is not sandbox-refused with the token: ' +
          allTokens.pointerLock);
        assert.equal(allTokens.orientation, 'resolved',
          'orientation lock resolves with the token');
        assert.match(allTokens.orientationInvalid,
          /^TypeError: .*not a valid enum value of type OrientationLockType\.$/,
          'an invalid orientation value still refuses');
        assert.match(allTokens.requestStorageAccess,
          /^NotAllowedError: /,
          'a blocked storage-access prompt refuses');
        assert.equal(allTokens.showModal, 'true',
          'showModal opens with allow-modals');
        assert.deepEqual(allTokens.printEvents, ['before', 'after'],
          'print runs with allow-modals in a visible frame');

        /* An external-scheme link's target is judged as the
         * navigation it names: _blank and a named target with
         * no frame standing under it are pop-ups, _top and
         * _parent (the tab's top document here) are top
         * navigation. allow-popups alone does not carry a
         * _top external link to the shell confirmation, and
         * allow-top-navigation alone does carry it while
         * still refusing the pop-up forms. A self hand-off
         * stands under the custom-protocols restriction: with
         * no token that clears it (allow-popups,
         * allow-top-navigation, or
         * allow-top-navigation-to-custom-protocols itself, or
         * allow-top-navigation-by-user-activation behind the
         * click) neither a link nor a form asks, and a known
         * scheme is not handed off either; the
         * custom-protocols token alone carries the self forms
         * and no other target. */
        await typeAddress(page, fixtureBase + '/srcdoc-sandbox');
        await waitForTabTitle(page, 'Srcdoc Sandbox');
        const extChild = async (name) => {
          const child = page.frames().find((f) => f.name() === name);
          assert.ok(child, name + ' frame stands');
          await child.waitForSelector('#ext-top',
            { timeout: 15000 });
          return child;
        };
        const extConfirm = async (child, selector, shown, label) => {
          await child.click(selector);
          if (shown) {
            await page.ui.waitForFunction(
              () => document.getElementById('toasts').textContent
                .includes('yoroxytest:'),
              null, { timeout: 15000, polling: 100 });
            await page.click('#toasts .toast .toast-close');
            await page.ui.waitForFunction(
              () => !document.getElementById('toasts').textContent
                .includes('yoroxytest:'),
              null, { timeout: 15000, polling: 100 });
          } else {
            await assertStable(
              async () => (await page.ui.textContent('#toasts'))
                .includes('yoroxytest:'),
              { windowMs: 400, expected: false, message: label });
          }
        };
        const extPop = await extChild('sd-pop');
        await extConfirm(extPop, '#ext-top', false,
          'allow-popups alone asks no confirmation for a ' +
          '_top external link');
        await extConfirm(extPop, '#ext-parent', false,
          'allow-popups alone asks no confirmation for a ' +
          '_parent external link');
        await extConfirm(extPop, '#ext-blank', true,
          'allow-popups carries a _blank external link');
        await extConfirm(extPop, '#ext-named', true,
          'allow-popups carries a named external link');
        const extTop = await extChild('sd-top');
        await extConfirm(extTop, '#ext-top', true,
          'allow-top-navigation carries a _top external link');
        await extConfirm(extTop, '#ext-parent', true,
          'allow-top-navigation carries a _parent external link');
        await extConfirm(extTop, '#ext-blank', false,
          'allow-top-navigation alone asks no confirmation ' +
          'for a _blank external link');
        await extConfirm(extTop, '#ext-named', false,
          'allow-top-navigation alone asks no confirmation ' +
          'for a named external link');
        await extConfirm(extPop, '#ext-self', true,
          'allow-popups carries a self external link');
        await extConfirm(extTop, '#ext-self', true,
          'allow-top-navigation carries a self external link');
        const extForms = await extChild('sd-forms');
        await extConfirm(extForms, '#ext-self', false,
          'no token asks no confirmation for a self ' +
          'external link');
        await extConfirm(extForms, '#ext-form-self', false,
          'no token asks no confirmation for a self ' +
          'external form');
        await extForms.click('#ext-mailto-self');
        await assertStable(async () => mailtoAttempts.length, {
          windowMs: 400,
          expected: 0,
          message: 'no token hands a self mailto link off',
        });
        const extCustom = await extChild('sd-custom');
        await extConfirm(extCustom, '#ext-self', true,
          'allow-top-navigation-to-custom-protocols carries ' +
          'a self external link');
        await extConfirm(extCustom, '#ext-form-self', true,
          'allow-top-navigation-to-custom-protocols carries ' +
          'a self external form');
        await extConfirm(extCustom, '#ext-top', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _top external link');
        await extConfirm(extCustom, '#ext-parent', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _parent external link');
        await extConfirm(extCustom, '#ext-blank', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _blank external link');
        await extConfirm(extCustom, '#ext-named', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a named external link');
        await extConfirm(extCustom, '#ext-form-top', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _top external form');
        await extCustom.click('#ext-mailto-self');
        await pollUntil(async () => mailtoAttempts.length,
          (count) => count >= 1,
          { timeoutMs: 15000,
            message: 'the custom-protocols token hands a ' +
              'self mailto link off' });
        const extByua = await extChild('sd-byua');
        await extConfirm(extByua, '#ext-self', true,
          'allow-top-navigation-by-user-activation carries ' +
          'a clicked self external link');
        await extConfirm(extByua, '#ext-top', true,
          'allow-top-navigation-by-user-activation carries ' +
          'a clicked _top external link');
        await extConfirm(extByua, '#ext-parent', true,
          'allow-top-navigation-by-user-activation carries ' +
          'a clicked _parent external link');
        await extConfirm(extByua, '#ext-blank', false,
          'allow-top-navigation-by-user-activation asks no ' +
          'confirmation for a _blank external link');
        assert.equal(realPageOpened, false,
          'no external-scheme form opened a real page');

        /* Print: a foreground print swaps link hrefs in
         * the document and in open and script-made closed
         * shadow trees; a background tab's print is
         * suppressed, announced, and rate-limited as a
         * background dialog is. */
        frame = await reloadLinks();
        const swaps = await frame.evaluate(async () => {
          const counts = { document: 0, open: 0, made: 0, xlink: 0 };
          const watch = (root, key) => {
            new MutationObserver((records) => {
              for (const record of records) {
                if (record.attributeName === 'href' ||
                    record.attributeName === 'xlink:href') {
                  counts[key]++;
                }
              }
            }).observe(root, {
              attributes: true,
              attributeFilter: ['href', 'xlink:href'],
              subtree: true,
            });
          };
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          svg.innerHTML = '<a><text>x</text></a>';
          svg.querySelector('a').setAttributeNS(
            'http://www.w3.org/1999/xlink', 'xlink:href',
            new URL('/p3', document.baseURI).href);
          document.body.append(svg);
          watch(svg, 'xlink');
          watch(document.getElementById('cs-doc-link'), 'document');
          watch(document.getElementById('cs-open-host').shadowRoot,
            'open');
          const made = document.getElementById('cs-made-host');
          const madeRoot = made.attachShadow({ mode: 'closed' });
          madeRoot.innerHTML = '<a href="/p3">made</a>';
          watch(madeRoot, 'made');
          window.print();
          await new Promise((r) => setTimeout(r, 500));
          return counts;
        });
        assert.ok(swaps.document >= 2,
          'a foreground print swaps the document link: ' +
          JSON.stringify(swaps));
        assert.ok(swaps.open >= 2,
          'a foreground print swaps the open shadow link: ' +
          JSON.stringify(swaps));
        assert.ok(swaps.made >= 2,
          'a foreground print swaps the script-made closed link: ' +
          JSON.stringify(swaps));
        assert.ok(swaps.xlink >= 2,
          'a foreground print swaps an SVG xlink:href link: ' +
          JSON.stringify(swaps));

        const backTab = (await tabsInfo(page))[0];
        await page.click('#new-tab-btn');
        await waitForTabCount(page, 4);
        await typeAddress(page, fixtureBase + '/p3');
        await waitForTabTitle(page, 'Page 3');
        const backFrame = await frameOf(page, backTab.id);
        const backPrint = await backFrame.evaluate(async () => {
          const events = [];
          window.addEventListener('beforeprint', () => {
            events.push('before');
          });
          window.addEventListener('afterprint', () => {
            events.push('after');
          });
          window.print();
          await new Promise((r) => setTimeout(r, 400));
          let threw = '';
          for (let i = 0; i < 25 && !threw; i++) {
            try { window.print(); } catch (err) {
              threw = err.name + ': ' + err.message;
            }
          }
          return { events, threw };
        });
        assert.deepEqual(backPrint.events, [],
          'a background tab print fires no print events');
        assert.match(backPrint.threw, /suppressed/,
          'repeated background prints throw, as dialogs do: ' +
          backPrint.threw);
        const printToasts = await page.ui.textContent('#toasts');
        assert.ok(printToasts.includes(
          'tried to print from a background tab'),
          'the suppressed print is announced: ' + printToasts);
        const frontFrame = await activeFrame(page);
        const frontPrint = await frontFrame.evaluate(async () => {
          const events = [];
          window.addEventListener('beforeprint', () => {
            events.push('before');
          });
          window.addEventListener('afterprint', () => {
            events.push('after');
          });
          window.print();
          await new Promise((r) => setTimeout(r, 400));
          return events;
        });
        assert.deepEqual(frontPrint, ['before', 'after'],
          'a foreground tab print runs');
      });
    });
  });

  it('NEW-T81: disconnect and preventSilentAccess stand gated, query names answer from the shell, MathML href links plan', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T81', page, async () => {
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(fixtureBase)) direct.push(req.url());
        });
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const res = {};
          if (typeof IdentityCredential !== 'undefined' &&
              typeof IdentityCredential.disconnect === 'function') {
            try {
              await IdentityCredential.disconnect({
                configURL: 'https://idp.example.invalid/fedcm.json',
                clientId: 'probe', accountHint: 'a'
              });
              res.disconnect = 'resolved';
            } catch (err) {
              res.disconnect = err.name + ': ' + err.message;
            }
          } else {
            res.disconnect = 'absent';
          }
          try {
            await navigator.credentials.preventSilentAccess();
            res.preventSilentAccess = 'resolved';
          } catch (err) {
            res.preventSilentAccess = 'reject:' + err.name;
          }
          try {
            await navigator.credentials.preventSilentAccess.call({});
            res.preventSilentAccessIllegal = 'resolved';
          } catch (err) {
            res.preventSilentAccessIllegal = 'reject:' + err.name;
          }
          res.query = {};
          for (const name of ['ambient-light-sensor', 'background-sync',
            'periodic-background-sync', 'top-level-storage-access',
            'background-fetch', 'pointer-lock', 'keyboard-lock']) {
            try {
              res.query[name] =
                (await navigator.permissions.query({ name })).state;
            } catch (err) {
              res.query[name] = 'throw:' + err.name;
            }
          }
          document.body.innerHTML =
            '<math><mi id="math-ctrl" href="/inner">x</mi></math>' +
            '<math><mi id="math-blank" href="/inner" ' +
            'target="_blank">y</mi></math>';
          return res;
        });
        assert.ok(out.disconnect === 'absent' ||
          out.disconnect ===
            'NetworkError: Error disconnecting account.',
          'disconnect is refused without a prompt: ' +
            out.disconnect);
        assert.equal(await promptVisible(page), false,
          'no permission prompt stands for disconnect');
        assert.equal(out.preventSilentAccess, 'resolved',
          'preventSilentAccess resolves as a no-op');
        assert.equal(out.preventSilentAccessIllegal, 'reject:TypeError',
          'preventSilentAccess keeps its brand check');
        assert.equal(out.query['ambient-light-sensor'], 'denied',
          'ambient-light-sensor query answers denied');
        for (const name of ['background-sync',
          'periodic-background-sync', 'top-level-storage-access',
          'background-fetch', 'pointer-lock', 'keyboard-lock']) {
          assert.equal(out.query[name], 'prompt',
            name + ' query answers the shell standing decision');
        }

        const mathFrame = await activeFrame(page);
        await mathFrame.locator('#math-ctrl')
          .click({ modifiers: ['Control'] });
        await waitForTabCount(page, 2);
        let tabs = await tabsInfo(page);
        assert.ok(tabs.some((t) => t.url === fixtureBase + '/inner'),
          'a ctrl-click on a MathML mi href opens a shell tab: ' +
            JSON.stringify(tabs.map((t) => t.url)));
        const blankFrame = await frameOf(page, tabs[0].id);
        await blankFrame.locator('#math-blank').click();
        await waitForTabCount(page, 3);
        tabs = await tabsInfo(page);
        assert.equal(
          tabs.filter((t) => t.url === fixtureBase + '/inner').length, 2,
          'a target=_blank MathML mi href opens a shell tab: ' +
            JSON.stringify(tabs.map((t) => t.url)));
        await assertNoDirect(direct, 600,
          'no NEW-T81 case reached the fixture origin directly');
      });
    });
  });

  it('NEW-T81b: style methods keep identity, facade fields survive delete, push variants stand apart', async () => {
    await withShellTest({ loadPath: '/p3' }, async (page) => {
      await withFailureArtifacts('NEW-T81b', page, async () => {
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const res = {};
          const div = document.createElement('div');
          document.body.appendChild(div);
          res.styleIdentity =
            div.style.setProperty === div.style.setProperty &&
            div.style.getPropertyValue === div.style.getPropertyValue;
          res.computedIdentity =
            getComputedStyle(div).getPropertyValue ===
            getComputedStyle(div).getPropertyValue;
          const strictDelete = (obj, key) => {
            'use strict';
            try {
              delete obj[key];
              return 'deleted';
            } catch (err) {
              return err.name;
            }
          };
          if (typeof Notification === 'function') {
            const n = new Notification('probe-title');
            res.notificationDelete = strictDelete(n, 'title');
            res.notificationTitle = n.title;
            res.notificationCloseDelete = strictDelete(n, 'close');
            res.notificationClose = typeof n.close;
          }
          if (navigator.serviceWorker) {
            res.swDelete =
              strictDelete(navigator.serviceWorker, 'controller');
            res.swController = navigator.serviceWorker.controller;
            res.swRegisterDelete =
              strictDelete(navigator.serviceWorker, 'register');
            res.swRegister = typeof navigator.serviceWorker.register;
          }
          const pushTrue = await navigator.permissions.query(
            { name: 'push', userVisibleOnly: true });
          const pushTrueAgain = await navigator.permissions.query(
            { name: 'push', userVisibleOnly: true });
          res.pushSame = pushTrue === pushTrueAgain;
          try {
            const pushFalse = await navigator.permissions.query(
              { name: 'push', userVisibleOnly: false });
            res.pushFalse = pushFalse === pushTrue
              ? 'same-facade' : 'distinct:' + pushFalse.state;
          } catch (err) {
            res.pushFalse = 'reject:' + err.name;
          }
          return res;
        });
        assert.equal(out.styleIdentity, true,
          'a style declaration answers the same method each read');
        assert.equal(out.computedIdentity, true,
          'a computed declaration answers the same method each read');
        if (out.notificationTitle !== undefined) {
          assert.equal(out.notificationDelete, 'TypeError',
            'deleting a notification field is refused');
          assert.equal(out.notificationTitle, 'probe-title',
            'the field still reads after the delete attempt');
          assert.equal(out.notificationClose, 'function',
            'close still stands after the delete attempt');
        }
        if (out.swController !== undefined) {
          assert.equal(out.swDelete, 'TypeError',
            'deleting the SW controller is refused');
          assert.equal(out.swController, null,
            'the controller still reads null');
          assert.equal(out.swRegister, 'function',
            'register still stands after the delete attempt');
        }
        assert.equal(out.pushSame, true,
          'one push descriptor answers one status facade');
        assert.ok(out.pushFalse === 'reject:NotSupportedError' ||
          out.pushFalse.startsWith('distinct:'),
          'push without userVisibleOnly is not collapsed into ' +
            'the userVisibleOnly status: ' + out.pushFalse);
      });
    });
  });

  it('NEW-T82: streaming HTML insertion stands absent and a fullscreen keyboardLock is dropped', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T82', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const proxied = [];
        page.on('request', (req) => {
          if (req.url().includes('/sj/')) proxied.push(req.url());
        });
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {
            elementStream: typeof Element.prototype.streamHTMLUnsafe,
            elementAppend:
              typeof Element.prototype.streamAppendHTMLUnsafe,
            shadowStream: typeof ShadowRoot.prototype.streamHTMLUnsafe,
            shadowAppend:
              typeof ShadowRoot.prototype.streamAppendHTMLUnsafe,
            setUnsafe: typeof Element.prototype.setHTMLUnsafe,
          };
          /* A page feature-detecting the streaming form, as a
           * site that also serves Firefox does: with the form
           * absent it inserts through setHTMLUnsafe, whose
           * markup stands rewritten. */
          const box = document.createElement('div');
          box.id = 'stream-fallback-box';
          document.body.append(box);
          const markup = '<img id="stream-fallback-img" src="' +
            fixture + '/icon.png?stream-fallback=1" alt="">' +
            '<a id="stream-fallback-a" href="' + fixture +
            '/p2?stream-fallback=a">a</a>';
          if (typeof box.streamHTMLUnsafe === 'function') {
            res.route = 'stream';
            const writer = box.streamHTMLUnsafe().getWriter();
            await writer.write(markup);
            await writer.close();
          } else {
            res.route = 'setHTMLUnsafe';
            box.setHTMLUnsafe(markup);
          }
          const host = document.createElement('div');
          document.body.append(host);
          const root = host.attachShadow({ mode: 'open' });
          res.shadowRoute =
            typeof root.streamHTMLUnsafe === 'function'
              ? 'stream' : 'setHTMLUnsafe';
          if (res.shadowRoute === 'stream') {
            const writer = root.streamHTMLUnsafe().getWriter();
            await writer.write('<img src="' + fixture +
              '/icon.png?stream-fallback=shadow" alt="">');
            await writer.close();
          } else {
            root.setHTMLUnsafe('<img src="' + fixture +
              '/icon.png?stream-fallback=shadow" alt="">');
          }
          /* The fullscreen request a click makes, naming a
           * keyboard lock: the member is counted as it is read,
           * so a second read answering differently cannot
           * smuggle the lock past the judgement. */
          window.__fsKeyboardLockReads = 0;
          window.__fsResult = null;
          const button = document.createElement('button');
          button.id = 'fs-keyboard-lock';
          button.textContent = 'fullscreen';
          button.addEventListener('click', () => {
            const options = {
              navigationUI: 'auto',
              get keyboardLock() {
                window.__fsKeyboardLockReads++;
                return 'system';
              },
            };
            document.body.requestFullscreen(options).then(
              () => {
                window.__fsResult = 'resolved:' +
                  !!document.fullscreenElement;
              },
              (err) => {
                window.__fsResult = 'reject:' + err.name + ': ' +
                  err.message;
              });
          });
          document.body.append(button);
          await new Promise((r) => setTimeout(r, 600));
          return res;
        }, fixtureBase);
        assert.equal(out.elementStream, 'undefined',
          'Element streamHTMLUnsafe stands absent');
        assert.equal(out.elementAppend, 'undefined',
          'Element streamAppendHTMLUnsafe stands absent');
        assert.equal(out.shadowStream, 'undefined',
          'ShadowRoot streamHTMLUnsafe stands absent');
        assert.equal(out.shadowAppend, 'undefined',
          'ShadowRoot streamAppendHTMLUnsafe stands absent');
        assert.equal(out.setUnsafe, 'function',
          'setHTMLUnsafe stands as the fallback');
        assert.equal(out.route, 'setHTMLUnsafe',
          'the page falls back to setHTMLUnsafe');
        assert.equal(out.shadowRoute, 'setHTMLUnsafe',
          'the shadow tree falls back to setHTMLUnsafe');
        assert.ok(proxied.length >= 2,
          'the fallback images load through the proxy: ' +
            proxied.length);
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          for (const entry of raw) {
            if (!entry.attrs.id ||
                !entry.attrs.id.startsWith('stream-fallback-')) {
              continue;
            }
            for (const [name, value] of
              Object.entries(entry.attrs)) {
              assert.ok(!value.includes(fixtureBase),
                entry.attrs.id + ' ' + name +
                ' carries no plain real address: ' + value);
            }
          }
        }

        const fsFrame = await activeFrame(page);
        await fsFrame.click('#fs-keyboard-lock');
        await fsFrame.waitForFunction(
          () => window.__fsResult, null,
          { timeout: 15000, polling: 100 });
        const fs = await fsFrame.evaluate(async () => {
          const result = {
            result: window.__fsResult,
            reads: window.__fsKeyboardLockReads,
          };
          if (document.fullscreenElement) {
            await document.exitFullscreen().catch(() => {});
          }
          return result;
        });
        assert.equal(fs.result, 'resolved:true',
          'fullscreen enters with the keyboard lock dropped: ' +
            fs.result);
        assert.equal(fs.reads, 1,
          'the keyboardLock member is read once');
        assert.equal(await promptVisible(page), false,
          'no shell prompt stands for the dropped lock');
        await assertNoDirect(direct, 600,
          'no NEW-T82 case reached the fixture origin directly');
      });
    });
  });

  it('NEW-T83: a named sandboxed frame from execCommand insertHTML answers the facade at once', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T83', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const ed = document.createElement('div');
          ed.contentEditable = 'true';
          ed.innerHTML = '<p>edit</p>';
          document.body.append(ed);
          ed.focus();
          const sel = getSelection();
          sel.selectAllChildren(ed);
          sel.collapseToEnd();
          let inputStored = null;
          ed.addEventListener('input', () => {
            inputStored = window.execchild;
          });
          const other = fixture.replace('127.0.0.1', 'localhost');
          res.exec = document.execCommand('insertHTML', false,
            '<iframe sandbox="" name="execchild" src="' +
            other + '/p2"></iframe>');
          const sameTaskStored = window.execchild;
          res.iframe = !!ed.querySelector('iframe');
          await new Promise((r) => setTimeout(r, 900));
          const docOf = (value) => {
            try { return value.document.title; }
            catch (err) { return 'throw:' + err.name; }
          };
          res.inputDoc = docOf(inputStored);
          res.sameTaskDoc = docOf(sameTaskStored);
          res.laterDoc = docOf(window.execchild);
          return res;
        }, fixtureBase);
        assert.equal(out.exec, true, 'the insertHTML ran');
        assert.equal(out.iframe, true, 'the frame stands inserted');
        assert.equal(out.inputDoc, 'throw:SecurityError',
          'the input handler held the facade, not the real child');
        assert.equal(out.sameTaskDoc, 'throw:SecurityError',
          'the inserting script held the facade, not the real child');
        assert.equal(out.laterDoc, 'throw:SecurityError',
          'the named child stands judged after load');
        await assertNoDirect(direct, 600,
          'no NEW-T83 case reached the fixture origin directly');
      });
    });
  });

  it('NEW-T84: the favicon fetch names the declaring document as its initiator', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T84', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        await fetch(fixtureBase + '/compat-reset');
        await typeAddress(page, fixtureBase + '/favicon-headers-page');
        await atUrl(page, fixtureBase + '/favicon-headers-page');
        /* The favicon fetch does not land in Firefox in this
         * checkout at all (SEC-T8 stands failing there the
         * same way), so the recorded headers are judged where
         * the fetch runs. */
        if (browserEngineName() === 'chromium') {
          const recorded = await pollUntil(
            async () => (await (await fetch(
              fixtureBase + '/compat-state')).json()).headers
              .filter((h) => h.path.includes('case=favicon84')),
            (hits) => hits.length >= 1,
            { timeoutMs: 20000, message: 'the favicon fetch lands' },
          );
          const hit = recorded[0];
          assert.equal(hit.secFetchSite, 'same-origin',
            'the favicon fetch stands same-origin to its document');
          assert.equal(hit.referer, null,
            'the favicon fetch carries no referrer');
          assert.ok(hit.cookie && hit.cookie.includes('c-strict=fav84'),
            'the favicon fetch carries the site cookies: ' +
              hit.cookie);
        }
        await assertNoDirect(direct, 600,
          'no NEW-T84 case reached the fixture origin directly');
      });
    });
  });


  it('NEW-T85: meta og:url stands proxied, denylisted headers stand off', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T85', page, async () => {
          const frame = await activeFrame(page);
          const direct = watchDirect(page, fixtureBase);
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const make = (id, keyAttr, key, path) => {
              const meta = document.createElement('meta');
              meta.id = id;
              meta.setAttribute(keyAttr, key);
              meta.setAttribute('content', fixture + path);
              document.head.append(meta);
              return meta;
            };
            const og = make('t85-og-url', 'property', 'og:url',
              '/t85-og-canonical');
            const tw = make('t85-twitter-url', 'name',
              'twitter:url', '/t85-twitter-canonical');
            const holder = document.createElement('div');
            holder.innerHTML =
              '<meta id="t85-og-markup" property="og:url" ' +
              'content="' + fixture + '/t85-og-markup">';
            document.body.append(holder);
            await new Promise((r) => setTimeout(r, 300));
            res.ogRead = og.getAttribute('content');
            res.twRead = tw.getAttribute('content');
            res.markupRead = holder.querySelector('#t85-og-markup')
              .getAttribute('content');
            const answer = await fetch('/integrity-policy-page');
            res.status = answer.status;
            res.headers = {};
            for (const name of [
              'accept-ch', 'critical-ch', 'sourcemap',
              'x-sourcemap', 'server-timing',
              'cross-origin-opener-policy-report-only',
              'cross-origin-embedder-policy-report-only',
              'document-policy-report-only',
              'permissions-policy-report-only',
              'integrity-policy',
              'integrity-policy-report-only',
              'document-isolation-policy',
              'document-isolation-policy-report-only',
            ]) {
              res.headers[name] = answer.headers.get(name);
            }
            return res;
          }, fixtureBase);
          assert.equal(out.ogRead, fixtureBase + '/t85-og-canonical',
            'og:url reads back real');
          assert.equal(out.twRead,
            fixtureBase + '/t85-twitter-canonical',
            'twitter:url reads back real');
          assert.equal(out.markupRead,
            fixtureBase + '/t85-og-markup',
            'a markup og:url reads back real');
          assert.equal(out.status, 200, 'the header probe answers');
          for (const [name, value] of Object.entries(out.headers)) {
            assert.equal(value, null,
              name + ' stands off the proxied answer: ' + value);
          }
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            for (const id of [
              't85-og-url', 't85-twitter-url', 't85-og-markup',
            ]) {
              const entry = raw.find((item) => item.attrs.id === id);
              assert.ok(entry, id + ' stands in the raw document');
              assert.ok(entry.attrs.content &&
                !entry.attrs.content.includes(fixtureBase),
                id + ' content carries no plain real address: ' +
                entry.attrs.content);
            }
          }
          await assertNoDirect(direct, 600,
            'no NEW-T85 case reached the fixture origin directly');
        });
      });
  });

  it('NEW-T86: cookie sync reaches no site script or standalone page', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, appBase, context }) => {
        await withFailureArtifacts('NEW-T86', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          /* A same-origin internal page opened outside the
           * shell, listening on the real container: it is no
           * cookie-sync recipient. */
          const standalone = await context.newPage();
          await standalone.goto(appBase + '/internal/version.html');
          /* In Chromium the page stands controlled and the
           * unfiltered broadcast reaches its listener; in
           * Firefox it stands uncontrolled and hears nothing
           * either way, so there the silence is the standing
           * shape and the about:blank child above is the
           * discriminating case. */
          await standalone.evaluate(() => {
            window.__t86msgs = [];
            navigator.serviceWorker.addEventListener('message',
              (e) => {
                try {
                  window.__t86msgs.push(JSON.stringify(e.data));
                } catch { window.__t86msgs.push('unserialisable'); }
              });
          });
          const out = await frame.evaluate(async (fixture) => {
            const res = { heard: {} };
            const wait = (ms) =>
              new Promise((r) => setTimeout(r, ms));
            const listen = (name, win) => {
              res.heard[name] = [];
              try {
                const sw = win.navigator.serviceWorker;
                if (!sw) {
                  res.heard[name].push('no-container');
                  return null;
                }
                sw.addEventListener('message', (e) => {
                  try {
                    res.heard[name].push(JSON.stringify(e.data));
                  } catch {
                    res.heard[name].push('unserialisable');
                  }
                });
                return sw;
              } catch (err) {
                res.heard[name].push('throw:' + err.name);
                return null;
              }
            };
            const mk = (setup) => new Promise((resolve) => {
              const f = document.createElement('iframe');
              f.onload = () => setTimeout(() => resolve(f), 200);
              document.body.appendChild(f);
              if (setup) setup(f);
            });
            /* The about:blank child, its container grabbed in
             * the same task that inserts it and again after
             * load: neither grab may hear the broadcast. A
             * cookie standing before the frame is made is the
             * one its jar copy carries. */
            document.cookie = 't86seed=1; path=/';
            const blank = document.createElement('iframe');
            document.body.appendChild(blank);
            listen('blankImmediate', blank.contentWindow);
            await wait(400);
            const blankSw = listen('blank', blank.contentWindow);
            res.blankController = blankSw
              ? String(blankSw.controller) : 'none';
            res.blankRegistrations = -1;
            if (blankSw) {
              try {
                res.blankRegistrations =
                  (await blankSw.getRegistrations()).length;
              } catch (err) {
                res.blankRegistrations = 'throw:' + err.name;
              }
            }
            let blankRegister = 'none';
            if (blankSw) {
              try {
                await blankSw.register('/t86-sw.js');
                blankRegister = 'resolved';
              } catch (err) { blankRegister = 'reject:' + err.name; }
            }
            res.blankRegister = blankRegister;
            /* The srcdoc child with its document named before
             * insertion, the shape whose jar the sync updates
             * in both engines. */
            const sd = await new Promise((resolve) => {
              const f = document.createElement('iframe');
              f.srcdoc = '<title>sd86</title>sd86';
              f.onload = () => setTimeout(() => resolve(f), 200);
              document.body.appendChild(f);
            });
            listen('srcdoc', sd.contentWindow);
            const blob = await mk((f) => {
              f.src = URL.createObjectURL(new Blob(
                ['<title>blob86</title>blob86'],
                { type: 'text/html' }));
            });
            listen('blob', blob.contentWindow);
            window.__t86blank = blank;
            window.__t86srcdoc = sd;
            /* Three cookie settings: another site's fetch
             * (HttpOnly among them), a document.cookie write
             * and a same-site fetch. */
            const other = fixture.replace('127.0.0.1', 'localhost');
            await fetch(other + '/compat-set-cookies?label=t86other');
            document.cookie = 't86doc=1; path=/';
            await fetch('/compat-set-cookies?label=t86same');
            await wait(900);
            res.cookie = document.cookie;
            res.blankCookie = blank.contentWindow.document.cookie;
            res.srcdocCookie = sd.contentWindow.document.cookie;
            return res;
          }, fixtureBase);
          for (const [name, msgs] of Object.entries(out.heard)) {
            assert.deepEqual(
              msgs.filter((m) => m.includes('t86') ||
                m.includes('$controller$setCookie') ||
                m.includes('127.0.0.1') || m.includes('localhost')),
              [], name + ' hears no cookie sync: ' + msgs.join(' | '));
          }
          assert.equal(out.blankController, 'null',
            'the about:blank child has no service-worker controller');
          assert.equal(out.blankRegistrations, 0,
            'the about:blank child lists no registrations');
          assert.match(out.blankRegister, /^reject:/,
            'the about:blank child cannot register a worker: ' +
              out.blankRegister);
          assert.match(out.cookie, /c-default=t86same/,
            'the document reads the same-site cookie: ' + out.cookie);
          assert.match(out.cookie, /t86doc=1/,
            'the document reads its own cookie: ' + out.cookie);
          assert.ok(!out.cookie.includes('c-httponly'),
            'document.cookie holds no HttpOnly cookie: ' + out.cookie);
          assert.match(out.blankCookie, /t86seed=1/,
            'the about:blank child reads the cookie standing ' +
              'when its frame was made: ' + out.blankCookie);
          assert.match(out.srcdocCookie, /c-default=t86same/,
            'the srcdoc child reads the fetched cookie: ' +
              out.srcdocCookie);
          const standaloneMsgs = await standalone.evaluate(
            () => window.__t86msgs);
          assert.deepEqual(
            standaloneMsgs.filter((m) => m.includes('t86') ||
              m.includes('$controller$setCookie')),
            [], 'the standalone page hears no cookie sync: ' +
              standaloneMsgs.join(' | '));
          /* A cookie another tab sets reaches the first tab's
           * document and its srcdoc child. The about:blank
           * child's jar stands as the copy taken when its
           * frame was made, so it does not reach that child,
           * as a cookie set after its making in its own tab
           * does not either. */
          await typeAddress(page, fixtureBase + '/p2', { alt: true });
          await waitForTabCount(page, 2);
          await atUrl(page, fixtureBase + '/p2');
          const frame2 = await activeFrame(page);
          await frame2.evaluate(() => {
            document.cookie = 't86tab2=1; path=/';
          });
          const reflected = await pollUntil(
            () => frame.evaluate(() => ({
              cookie: document.cookie,
              blank: window.__t86blank.contentWindow.document.cookie,
              srcdoc:
                window.__t86srcdoc.contentWindow.document.cookie,
            })),
            (v) => v.cookie.includes('t86tab2=1') &&
              v.srcdoc.includes('t86tab2=1'),
            { timeoutMs: 15000,
              message: 'the other tab cookie reaches tab one' });
          assert.match(reflected.cookie, /t86tab2=1/,
            'the other tab cookie reaches the document');
          assert.ok(!reflected.blank.includes('t86tab2=1'),
            'the about:blank jar stands as its creation copy: ' +
              reflected.blank);
          /* A controller init posted from the standalone page,
           * naming the live tab controller's own prefix and
           * id, replaces nothing: the proxied fetch after it
           * still answers. */
          const tabFrameUrl = frame.url();
          const prefix = new URL(tabFrameUrl).pathname
            .split('/').slice(0, 3).join('/') + '/';
          const controllerId = prefix.split('/')[2];
          await standalone.evaluate(async ({ prefix: p, id }) => {
            const channel = new MessageChannel();
            const registration =
              await navigator.serviceWorker.getRegistration();
            registration.active.postMessage(
              { $controller$init: { prefix: p, id } },
              [channel.port2]);
          }, { prefix, id: controllerId });
          const afterSpoof = await frame.evaluate(async () => {
            try {
              const answer = await fetch(
                '/compat-set-cookies?label=t86after',
                { signal: AbortSignal.timeout(8000) });
              return answer.status + ':' + document.cookie;
            } catch (err) {
              return 'throw:' + err.name;
            }
          });
          assert.match(afterSpoof, /^200:/,
            'the proxied fetch answers after the spoofed init: ' +
              afterSpoof);
          assert.match(afterSpoof, /c-default=t86after/,
            'cookie sync stands after the spoofed init: ' +
              afterSpoof);
          await standalone.close();
          await assertNoDirect(direct, 600,
            'no NEW-T86 case reached the fixture origin directly');
        });
      });
  });

  it('NEW-T87: pageswap activation names the real address same-site and stands null cross-site', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T87', page, async () => {
          const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
          const arm = async (key) => {
            const frame = await activeFrame(page);
            return frame.evaluate((storageKey) => {
              localStorage.removeItem(storageKey);
              addEventListener('pageswap', (event) => {
                const activation = event.activation;
                localStorage.setItem(storageKey, JSON.stringify(
                  activation ? {
                    from: activation.from && activation.from.url,
                    entry: activation.entry && activation.entry.url,
                  } : null));
              });
              return typeof PageSwapEvent;
            }, key);
          };
          const read = async (key) => {
            const frame = await activeFrame(page);
            return frame.evaluate(
              (storageKey) => localStorage.getItem(storageKey), key);
          };
          const supported = await arm('t87-same');
          await typeAddress(page, fixtureBase + '/p3');
          await page.waitForTimeout(1500);
          const sameRaw = await read('t87-same');
          if (supported !== 'function' || sameRaw === null) {
            /* A browser with no pageswap (or no cross-document
             * view transition) hands the old page nothing. */
            assert.equal(sameRaw, null,
              'no pageswap record stands where the event ' +
              'does not fire: ' + sameRaw);
            return;
          }
          const same = JSON.parse(sameRaw);
          assert.ok(same, 'a same-site activation stands: ' + sameRaw);
          assert.equal(same.from, fixtureBase + '/',
            'the activation from address reads real');
          assert.equal(same.entry, fixtureBase + '/p3',
            'the activation entry address reads real');
          await arm('t87-cross');
          await typeAddress(page, otherBase + '/p3');
          await page.waitForTimeout(1500);
          await typeAddress(page, fixtureBase + '/p3');
          await page.waitForTimeout(1500);
          const crossRaw = await read('t87-cross');
          assert.equal(crossRaw, 'null',
            'a cross-site activation stands null, naming no ' +
            'destination: ' + crossRaw);
        });
      });
  });
  it('NEW-T88: a javascript: frame src stands taken off, allow origins stand as src, created permission elements are taken off on insertion', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T88', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async (fixture) => {
            const res = { routes: {} };
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            /* A javascript: address whose string result is a
             * document: left standing, that document runs
             * unpatched on the proxy origin - the marker, the
             * shell storage and a direct import included. */
            const jsUrl = (name, prefix) => (prefix || 'javascript:') +
              JSON.stringify('<h1>jsdoc-' + name + '</h1><script>' +
                'parent.__t88_' + name + ' = 1;' +
                'imp' + 'ort(' + JSON.stringify(
                  fixture + '/probe-module.js?t88=' + name) +
                ').catch(() => {});</script>');
            const record = async (name, el, attrName) => {
              await wait(450);
              res.routes[name] = {
                marker: window['__t88_' + name],
                readback: el
                  ? el.getAttribute(attrName || 'src') : null,
                doc: el && el.contentDocument &&
                  el.contentDocument.body
                  ? el.contentDocument.body.textContent : null,
              };
            };

            const prop = document.createElement('iframe');
            prop.id = 't88-prop';
            document.body.append(prop);
            prop.src = jsUrl('prop', ' javascript:');
            await record('prop', prop);

            const attr = document.createElement('iframe');
            attr.id = 't88-attr';
            document.body.append(attr);
            attr.setAttribute('src',
              jsUrl('attr', '\x01JaVa\tscript:'));
            await record('attr', attr);

            const holder = document.createElement('div');
            document.body.append(holder);
            holder.innerHTML = '<iframe id="t88-html" src="' +
              jsUrl('html').replace(/"/g, '&quot;') + '"></iframe>';
            await record('html', holder.querySelector('#t88-html'));

            const host = document.createElement('div');
            document.body.append(host);
            const root = host.attachShadow({ mode: 'open' });
            root.innerHTML = '<iframe id="t88-shadow" src="' +
              jsUrl('shadow').replace(/"/g, '&quot;') +
              '"></iframe>';
            await record('shadow',
              root.querySelector('#t88-shadow'));

            const parsed = new DOMParser().parseFromString(
              '<iframe id="t88-parsed" src="' +
              jsUrl('parsed').replace(/"/g, '&quot;') +
              '"></iframe>', 'text/html');
            const adopted = document.adoptNode(
              parsed.querySelector('#t88-parsed'));
            document.body.append(adopted);
            await record('parsed', adopted);

            const tpl = document.createElement('template');
            tpl.innerHTML = '<iframe id="t88-template" src="' +
              jsUrl('template').replace(/"/g, '&quot;') +
              '"></iframe>';
            const clone = tpl.content.firstElementChild
              .cloneNode(true);
            document.body.append(clone);
            await record('template', clone);

            const ed = document.createElement('div');
            ed.id = 't88-editor';
            ed.contentEditable = 'true';
            ed.textContent = 'start ';
            document.body.append(ed);
            ed.focus();
            const sel = getSelection();
            sel.selectAllChildren(ed);
            sel.collapseToEnd();
            document.execCommand('insertHTML', false,
              '<iframe id="t88-exec" src="' +
              jsUrl('exec').replace(/"/g, '&quot;') +
              '"></iframe>');
            await record('exec', ed.querySelector('#t88-exec'));

            const srcdoc = document.createElement('iframe');
            srcdoc.id = 't88-srcdoc';
            srcdoc.srcdoc = '<iframe id="t88-srcdoc-child" src="' +
              jsUrl('srcdoc').replace(/"/g, '&quot;') +
              '"></iframe>';
            document.body.append(srcdoc);
            await wait(600);
            res.routes.srcdoc = {
              marker: window.__t88_srcdoc,
              readback: srcdoc.contentDocument &&
                srcdoc.contentDocument
                  .querySelector('#t88-srcdoc-child')
                  ? srcdoc.contentDocument
                    .querySelector('#t88-srcdoc-child')
                    .getAttribute('src')
                  : null,
            };

            const frameEl = document.createElement('frame');
            frameEl.id = 't88-frame';
            document.body.append(frameEl);
            frameEl.src = jsUrl('frame', 'JAVASCRIPT:');
            await record('frame', frameEl);

            const frameset = document.createElement('iframe');
            frameset.id = 't88-frameset';
            frameset.srcdoc = '<frameset><frame id="t88-fs-frame" ' +
              'src="' + jsUrl('frameset').replace(/"/g, '&quot;') +
              '"></frameset>';
            document.body.append(frameset);
            await wait(600);
            res.routes.frameset = {
              marker: window.__t88_frameset,
              readback: frameset.contentDocument &&
                frameset.contentDocument
                  .querySelector('#t88-fs-frame')
                  ? frameset.contentDocument
                    .querySelector('#t88-fs-frame')
                    .getAttribute('src')
                  : null,
            };

            const object = document.createElement('object');
            object.id = 't88-object';
            document.body.append(object);
            object.data = jsUrl('object');
            await record('object', object, 'data');
            const embed = document.createElement('embed');
            embed.id = 't88-embed';
            document.body.append(embed);
            embed.src = jsUrl('embed');
            await record('embed', embed);

            /* The allow list: a real origin stands as 'src'
             * raw and reads back as written, by markup, by
             * property and by setAttribute alike. */
            const allowHolder = document.createElement('div');
            document.body.append(allowHolder);
            allowHolder.innerHTML = '<iframe id="t88-allow-html" ' +
              'allow="camera ' + fixture + '; autoplay \'self\' ' +
              fixture + '; fullscreen *"></iframe>';
            const allowHtml =
              allowHolder.querySelector('#t88-allow-html');
            res.allowHtml = {
              attr: allowHtml.getAttribute('allow'),
              prop: allowHtml.allow,
            };
            const allowEl = document.createElement('iframe');
            allowEl.id = 't88-allow';
            document.body.append(allowEl);
            allowEl.allow = 'microphone ' + fixture;
            res.allowProp = {
              attr: allowEl.getAttribute('allow'),
              prop: allowEl.allow,
            };
            allowEl.setAttribute('allow',
              'geolocation ' + fixture + ' \'none\'');
            res.allowAttr = {
              attr: allowEl.getAttribute('allow'),
              prop: allowEl.allow,
            };

            /* A permission element is taken off as the
             * insertion returns: never connected in the
             * inserting task, taking no click and no
             * autolocate. */
            res.permission = {};
            for (const tag of ['camera', 'geolocation']) {
              const el = document.createElement(tag);
              const events = [];
              for (const type of ['stream', 'location',
                'promptaction', 'promptdismiss']) {
                el.addEventListener(type, () => events.push(type));
              }
              if (tag === 'geolocation') {
                el.setAttribute('autolocate', '');
              }
              document.body.append(el);
              const syncConnected = el.isConnected;
              el.click();
              await wait(300);
              res.permission[tag] = {
                localName: el.localName,
                namespaceURI: el.namespaceURI,
                ctor: el.constructor && el.constructor.name,
                syncConnected,
                connected: el.isConnected,
                events,
              };
              el.remove();
            }
            const nsEl = document.createElementNS(
              'http://www.w3.org/1999/xhtml', 'microphone');
            document.body.append(nsEl);
            await wait(200);
            res.permission.ns = {
              localName: nsEl.localName,
              namespaceURI: nsEl.namespaceURI,
              connected: nsEl.isConnected,
            };
            nsEl.remove();
            return res;
          }, fixtureBase);

          for (const [name, route] of Object.entries(out.routes)) {
            assert.equal(route.marker, undefined,
              'the ' + name + ' javascript: document runs ' +
              'nothing: ' + JSON.stringify(route));
            assert.ok(!String(route.doc).includes('jsdoc-'),
              'the ' + name + ' frame holds no javascript: ' +
              'document: ' + route.doc);
            assert.ok(
              /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i
                .test(String(route.readback)),
              'the ' + name + ' address reads back as ' +
              'written: ' + route.readback);
          }
          assert.equal(out.allowHtml.attr,
            'camera ' + fixtureBase + '; autoplay \'self\' ' +
            fixtureBase + '; fullscreen *',
            'a markup allow list reads back as written');
          assert.equal(out.allowHtml.prop, out.allowHtml.attr,
            'the allow property reads the markup form back');
          assert.deepEqual(out.allowProp, {
            attr: 'microphone ' + fixtureBase,
            prop: 'microphone ' + fixtureBase,
          }, 'an allow property assignment reads back');
          assert.deepEqual(out.allowAttr, {
            attr: 'geolocation ' + fixtureBase + ' \'none\'',
            prop: 'geolocation ' + fixtureBase + ' \'none\'',
          }, 'an allow setAttribute reads back');
          for (const tag of ['camera', 'geolocation']) {
            const el = out.permission[tag];
            assert.equal(el.localName, tag,
              'a created ' + tag + ' keeps its name');
            assert.equal(el.syncConnected, false,
              'a created ' + tag + ' is taken off as the ' +
              'insertion returns');
            assert.equal(el.connected, false,
              'a created ' + tag + ' does not stand');
            assert.deepEqual(el.events, [],
              'a created ' + tag + ' takes no click or ' +
              'autolocate: ' + el.events);
          }
          assert.equal(out.permission.ns.connected, false,
            'an XHTML-namespace microphone is taken off ' +
            'the same way');
          assert.equal(await promptVisible(page), false,
            'no shell prompt was shown for any of it');

          /* The raw attributes the browser holds: no frame
           * stands with a javascript: src or data at all,
           * and no allow list names the real origin. */
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            for (const id of ['t88-prop', 't88-attr', 't88-html',
              't88-shadow', 't88-parsed', 't88-template',
              't88-exec', 't88-srcdoc-child', 't88-frame',
              't88-fs-frame', 't88-embed']) {
              const entry = raw.find(
                (item) => item.attrs.id === id);
              assert.ok(entry, '#' + id + ' stands raw');
              assert.equal(entry.attrs.src, undefined,
                '#' + id + ' stands with no src attribute: ' +
                JSON.stringify(entry.attrs));
            }
            const objectEntry = raw.find(
              (item) => item.attrs.id === 't88-object');
            assert.ok(objectEntry, '#t88-object stands raw');
            assert.equal(objectEntry.attrs.data, undefined,
              '#t88-object stands with no data attribute: ' +
              JSON.stringify(objectEntry.attrs));
            const allowRaw = raw.find(
              (item) => item.attrs.id === 't88-allow-html');
            assert.equal(allowRaw.attrs.allow,
              'camera \'src\'; autoplay \'self\' \'src\'; ' +
              'fullscreen *',
              'a markup allow list stands with the origin ' +
              'as src: ' + allowRaw.attrs.allow);
            const allowElRaw = raw.find(
              (item) => item.attrs.id === 't88-allow');
            assert.equal(allowElRaw.attrs.allow,
              'geolocation \'src\' \'none\'',
              'a set allow list stands with the origin as ' +
              'src: ' + allowElRaw.attrs.allow);
            for (const entry of raw) {
              for (const [name, value] of
                Object.entries(entry.attrs)) {
                assert.ok(
                  !/javascript:/i.test(value) ||
                    name.startsWith('scramjet-attr-'),
                  'no raw ' + name + ' names a javascript: ' +
                  'address: ' + value.slice(0, 120));
              }
            }
          }
          await assertNoDirect(direct, 600,
            'no NEW-T88 case reaches the fixture origin ' +
            'directly');
        });
      });
  });

  it('NEW-T89: a blob module worker relative import resolves through the proxy and poisons nothing after it', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T89', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const blobUrl = (code, type) =>
              URL.createObjectURL(new Blob([code],
                { type: type || 'text/javascript' }));
            const runWorker = (url, opts) => new Promise(
              (resolve) => {
                let worker;
                try {
                  worker = new Worker(url, opts);
                } catch (err) {
                  resolve('ctor:' + err.name);
                  return;
                }
                const timer = setTimeout(
                  () => resolve('timeout'), 8000);
                worker.onmessage = (event) => {
                  clearTimeout(timer);
                  resolve(event.data);
                };
                worker.onerror = () => {
                  clearTimeout(timer);
                  resolve('error');
                };
              });
            const dynWorker = (label) => runWorker(blobUrl(
              'imp' + 'ort(' + JSON.stringify(
                fixture + '/probe-module.js?dyn=' + label) +
              ').then(() => postMessage("ok"))' +
              '.catch((e) => postMessage("err:" + e.message));'));
            const blobDocDyn = async (label) => {
              const el = document.createElement('iframe');
              el.src = blobUrl('<script type="module">' +
                'imp' + 'ort(' + JSON.stringify(
                  fixture + '/probe-module.js?doc=' + label) +
                ').then(() => parent.__t89Doc = "ok")' +
                '.catch((e) => parent.__t89Doc = ' +
                '"err:" + e.message);</script>', 'text/html');
              document.body.append(el);
              await wait(1500);
              const value = window.__t89Doc;
              window.__t89Doc = undefined;
              el.remove();
              return value;
            };
            res.beforeWorker = await dynWorker('before');
            res.beforeDoc = await blobDocDyn('before');
            /* The relative import names a module at the
             * site the blob names, as a relative address in
             * a blob worker resolves there. */
            res.relExisting = await runWorker(blobUrl(
              'imp' + 'ort "./probe-module.js";' +
              'postMessage("ran");'), { type: 'module' });
            res.relMissing = await runWorker(blobUrl(
              'imp' + 'ort "./missing-t89.js";' +
              'postMessage("ran");'), { type: 'module' });
            await wait(300);
            res.afterWorker = await dynWorker('after');
            res.afterDoc = await blobDocDyn('after');
            res.afterStatic = await runWorker(blobUrl(
              'imp' + 'ort ' + JSON.stringify(
                fixture + '/probe-module.js?static=after') +
              ';postMessage("ran");'), { type: 'module' });
            res.dataRelMissing = await runWorker(
              'data:text/javascript,' + encodeURIComponent(
                'imp' + 'ort "./missing-t89.js";'),
              { type: 'module' });
            await wait(300);
            res.afterDataWorker = await dynWorker('after-data');
            res.afterDataDoc = await blobDocDyn('after-data');
            return res;
          }, fixtureBase);
          assert.equal(out.beforeWorker, 'ok',
            'a dynamic import in a dedicated worker loads ' +
            'through the proxy before: ' + out.beforeWorker);
          assert.equal(out.beforeDoc, 'ok',
            'a dynamic import in a blob child document ' +
            'loads through the proxy before: ' +
            out.beforeDoc);
          assert.equal(out.relExisting, 'ran',
            'a relative static import in a blob module ' +
            'worker runs: ' + out.relExisting);
          assert.equal(out.relMissing, 'error',
            'a missing relative static import fails: ' +
            out.relMissing);
          assert.equal(out.afterWorker, 'ok',
            'a dynamic import in a dedicated worker still ' +
            'loads through the proxy after: ' +
            out.afterWorker);
          assert.equal(out.afterDoc, 'ok',
            'a dynamic import in a blob child document ' +
            'still loads through the proxy after: ' +
            out.afterDoc);
          assert.equal(out.afterStatic, 'ran',
            'a static import in a later module worker ' +
            'still runs: ' + out.afterStatic);
          assert.equal(out.dataRelMissing, 'error',
            'a data: module worker relative import fails: ' +
            out.dataRelMissing);
          assert.equal(out.afterDataWorker, 'ok',
            'a dynamic import still loads through the ' +
            'proxy after the data: failure: ' +
            out.afterDataWorker);
          assert.equal(out.afterDataDoc, 'ok',
            'a blob child dynamic import still loads ' +
            'through the proxy after the data: failure: ' +
            out.afterDataDoc);
          await assertNoDirect(direct, 600,
            'no NEW-T89 case reaches the fixture origin ' +
            'directly');
        });
      });
  });

  it('NEW-T90: beforeunload report matches the real handlers, device-change events stand held', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T90', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const present = () => page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().beforeUnload);
        const seen = {};
        const phase = async (name, fn) => {
          seen[name] = await frame.evaluate(fn);
          seen[name + 'Present'] = await present();
        };

        /* Held events, removed properties and the query answer,
         * read before any beforeunload phase touches the
         * window's own properties. */
        const held = await frame.evaluate(async () => {
          const res = { counts: {}, present: {} };
          const targets = [
            ['clipboardchange', navigator.clipboard,
              'onclipboardchange'],
            ['devicechange', navigator.xr, 'ondevicechange'],
            ['availabilitychanged', navigator.bluetooth,
              'onavailabilitychanged'],
          ];
          for (const [type, target, handler] of targets) {
            res.present[type] = !!target;
            res.counts[type] = 0;
            if (!target) continue;
            target.addEventListener(type, () => {
              res.counts[type] += 1;
            });
            try {
              target[handler] = () => { res.counts[type] += 10; };
            } catch (err) { /* no handler property stands */ }
            target.dispatchEvent(new Event(type));
          }
          res.ink = typeof navigator.ink;
          res.virtualKeyboard = typeof navigator.virtualKeyboard;
          try {
            res.clipboardWriteQuery = (await navigator.permissions
              .query({ name: 'clipboard-write' })).state;
          } catch (err) {
            res.clipboardWriteQuery = 'throw:' + err.name;
          }
          return res;
        });

        await phase('baseline', async () => {
          window.__t90 = { counts: {} };
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('captureAdd', async () => {
          const t = window.__t90;
          t.counts.capture = 0;
          t.captureFn = () => { t.counts.capture += 1; };
          window.addEventListener('beforeunload', t.captureFn, true);
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('captureMismatchRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.captureFn,
            false);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.capture;
        });
        await phase('captureRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.captureFn,
            true);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.capture;
        });
        await phase('bothCapturesAdd', async () => {
          const t = window.__t90;
          t.counts.both = 0;
          t.bothFn = () => { t.counts.both += 1; };
          window.addEventListener('beforeunload', t.bothFn, true);
          window.addEventListener('beforeunload', t.bothFn, false);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.both;
        });
        await phase('bothCapturesOneRemoved', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.bothFn,
            true);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.both;
        });
        await phase('bothCapturesRemoved', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.bothFn,
            false);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.both;
        });
        await phase('onceAdd', async () => {
          const t = window.__t90;
          t.counts.once = 0;
          t.onceFn = () => { t.counts.once += 1; };
          window.addEventListener('beforeunload', t.onceFn,
            { once: true });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('onceFired', async () => {
          const t = window.__t90;
          window.dispatchEvent(new Event('beforeunload'));
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.once;
        });
        await phase('onceRemovedAdd', async () => {
          const t = window.__t90;
          t.counts.onceRemoved = 0;
          t.onceRemovedFn = () => { t.counts.onceRemoved += 1; };
          window.addEventListener('beforeunload', t.onceRemovedFn,
            { once: true });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('onceRemoved', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload',
            t.onceRemovedFn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.onceRemoved;
        });
        await phase('signalAdd', async () => {
          const t = window.__t90;
          t.counts.signal = 0;
          t.signalFn = () => { t.counts.signal += 1; };
          t.controller = new AbortController();
          window.addEventListener('beforeunload', t.signalFn,
            { signal: t.controller.signal });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('signalAborted', async () => {
          const t = window.__t90;
          t.controller.abort();
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.signal;
        });
        await phase('signalAlreadyAborted', async () => {
          const controller = new AbortController();
          controller.abort();
          window.addEventListener('beforeunload', () => {},
            { signal: controller.signal });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('bodyAttr', async () => {
          document.body.setAttribute('onbeforeunload', 'void(0)');
          await new Promise((r) => setTimeout(r, 300));
          return null;
        });
        await phase('bodyAttrRemoved', async () => {
          document.body.removeAttribute('onbeforeunload');
          await new Promise((r) => setTimeout(r, 300));
          return null;
        });
        await phase('nestedFrame', async () => {
          const el = document.createElement('iframe');
          el.srcdoc = '<script>addEventListener(' +
            '"beforeunload", () => {});</' + 'script>';
          document.body.append(el);
          await new Promise((r) => setTimeout(r, 600));
          el.remove();
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('deleteAdd', async () => {
          const t = window.__t90;
          t.counts.delete = 0;
          t.deleteFn = () => { t.counts.delete += 1; };
          const deleted = delete window.addEventListener;
          const deletedRemove = delete window.removeEventListener;
          window.addEventListener('beforeunload', t.deleteFn);
          await new Promise((r) => setTimeout(r, 100));
          return { deleted, deletedRemove };
        });
        await phase('deleteRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.deleteFn);
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('assignAdd', async () => {
          const t = window.__t90;
          const before = window.addEventListener;
          window.addEventListener = () => {};
          const kept = window.addEventListener === before;
          t.assignFn = () => {};
          window.addEventListener('beforeunload', t.assignFn);
          await new Promise((r) => setTimeout(r, 100));
          return kept;
        });
        await phase('assignRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.assignFn);
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('defineHandler', async () => {
          const t = window.__t90;
          t.handlerFn = () => {};
          let threw = false;
          try {
            Object.defineProperty(window, 'onbeforeunload', {
              value: t.handlerFn, configurable: true,
            });
          } catch (err) { threw = true; }
          await new Promise((r) => setTimeout(r, 100));
          return threw;
        });
        await phase('handlerSet', async () => {
          const t = window.__t90;
          window.onbeforeunload = t.handlerFn;
          await new Promise((r) => setTimeout(r, 100));
          return window.onbeforeunload === t.handlerFn;
        });
        await phase('handlerCleared', async () => {
          window.onbeforeunload = null;
          await new Promise((r) => setTimeout(r, 100));
          return window.onbeforeunload;
        });
        await phase('deleteHandler', async () => {
          const deleted = delete window.onbeforeunload;
          window.onbeforeunload = window.__t90.handlerFn;
          await new Promise((r) => setTimeout(r, 100));
          return deleted;
        });
        await phase('handlerClearedAgain', async () => {
          window.onbeforeunload = null;
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        const shape = await frame.evaluate(() => {
          const own = (key) => {
            const d = Object.getOwnPropertyDescriptor(window, key);
            return d ? {
              writable: d.writable, configurable: d.configurable,
              enumerable: d.enumerable,
            } : null;
          };
          return {
            add: own('addEventListener'),
            remove: own('removeEventListener'),
            handler: own('onbeforeunload'),
            addIsPrototype: window.addEventListener ===
              EventTarget.prototype.addEventListener,
            removeIsPrototype: window.removeEventListener ===
              EventTarget.prototype.removeEventListener,
          };
        });

        const expectPresent = (name, expected) => {
          assert.equal(seen[name + 'Present'], expected,
            name + ' report stands ' + expected + ': ' +
            JSON.stringify(seen));
        };
        expectPresent('baseline', false);
        expectPresent('captureAdd', true);
        expectPresent('captureMismatchRemove', true);
        assert.equal(seen.captureMismatchRemove, 1,
          'the capture handler still fires after a bubble ' +
          'removal: ' + seen.captureMismatchRemove);
        expectPresent('captureRemove', false);
        assert.equal(seen.captureRemove, 1,
          'the capture handler no longer fires after its own ' +
          'removal: ' + seen.captureRemove);
        expectPresent('bothCapturesAdd', true);
        assert.equal(seen.bothCapturesAdd, 2,
          'both capture forms of one listener fire: ' +
          seen.bothCapturesAdd);
        expectPresent('bothCapturesOneRemoved', true);
        assert.equal(seen.bothCapturesOneRemoved, 3,
          'the bubble form stands after the capture form ' +
          'leaves: ' + seen.bothCapturesOneRemoved);
        expectPresent('bothCapturesRemoved', false);
        assert.equal(seen.bothCapturesRemoved, 3,
          'neither form fires after both leave: ' +
          seen.bothCapturesRemoved);
        expectPresent('onceAdd', true);
        expectPresent('onceFired', false);
        assert.equal(seen.onceFired, 1,
          'the once handler fired exactly once: ' +
          seen.onceFired);
        expectPresent('onceRemovedAdd', true);
        expectPresent('onceRemoved', false);
        assert.equal(seen.onceRemoved, 0,
          'a once handler removed by its own identity never ' +
          'fires: ' + seen.onceRemoved);
        expectPresent('signalAdd', true);
        expectPresent('signalAborted', false);
        assert.equal(seen.signalAborted, 0,
          'the signal handler no longer fires after abort: ' +
          seen.signalAborted);
        expectPresent('signalAlreadyAborted', false);
        expectPresent('bodyAttr', true);
        expectPresent('bodyAttrRemoved', false);
        expectPresent('nestedFrame', false);
        assert.deepEqual(seen.deleteAdd,
          { deleted: false, deletedRemove: false },
          'window add/removeEventListener cannot be deleted: ' +
          JSON.stringify(seen.deleteAdd));
        expectPresent('deleteAdd', true);
        expectPresent('deleteRemove', false);
        assert.equal(seen.assignAdd, true,
          'assigning window.addEventListener does not replace ' +
          'the tracking wrapper');
        expectPresent('assignAdd', true);
        expectPresent('assignRemove', false);
        assert.equal(seen.defineHandler, true,
          'defineProperty cannot replace onbeforeunload');
        expectPresent('defineHandler', false);
        assert.equal(seen.handlerSet, true,
          'onbeforeunload reads back the handler set');
        expectPresent('handlerSet', true);
        assert.equal(seen.handlerCleared, null,
          'onbeforeunload reads back null once cleared');
        expectPresent('handlerCleared', false);
        assert.equal(seen.deleteHandler, false,
          'window.onbeforeunload cannot be deleted');
        expectPresent('deleteHandler', true);
        expectPresent('handlerClearedAgain', false);
        for (const type of ['clipboardchange', 'devicechange',
          'availabilitychanged']) {
          if (held.present[type]) {
            assert.equal(held.counts[type], 0,
              type + ' stands held from page listeners and ' +
              'handlers: ' + held.counts[type]);
          }
        }
        assert.equal(held.ink, 'undefined',
          'navigator.ink stands removed: ' + held.ink);
        assert.equal(held.virtualKeyboard, 'undefined',
          'navigator.virtualKeyboard stands removed: ' +
          held.virtualKeyboard);
        assert.equal(held.clipboardWriteQuery, 'prompt',
          'clipboard-write query answers prompt: ' +
          held.clipboardWriteQuery);

        assert.deepEqual(shape, {
          add: { writable: false, configurable: false,
            enumerable: true },
          remove: { writable: false, configurable: false,
            enumerable: true },
          handler: { writable: undefined, configurable: false,
            enumerable: true },
          addIsPrototype: true,
          removeIsPrototype: true,
        }, 'the locked own properties stand in the recorded ' +
          'shape: ' + JSON.stringify(shape));
        await assertNoDirect(direct, 600,
          'no NEW-T90 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T91: listener identity, facade origin registry and shape, sinkId and protocol-handler judging stand', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T91', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        const present = () => page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().beforeUnload);

        const out = await frame.evaluate(async (fixture) => {
          const r = {};
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          /* Listener identity through the event wrapper. */
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn);
            el.addEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.dup = n;
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.dupAfterRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn, true);
            el.removeEventListener('click', fn, false);
            el.dispatchEvent(new Event('click'));
            r.captureAfterBubbleRemove = n;
            el.removeEventListener('click', fn, true);
            el.dispatchEvent(new Event('click'));
            r.captureAfterCaptureRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn, { passive: true });
            el.addEventListener('click', fn,
              { passive: false, once: true });
            el.dispatchEvent(new Event('click'));
            el.dispatchEvent(new Event('click'));
            r.passiveOnceDup = n;
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.passiveOnceAfterRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn, { once: true });
            el.dispatchEvent(new Event('click'));
            el.addEventListener('click', fn);
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.onceReaddRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            const controller = new AbortController();
            el.addEventListener('click', fn,
              { signal: controller.signal });
            controller.abort();
            el.addEventListener('click', fn);
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.signalReaddRemove = n;
          }
          /* PermissionStatus facade: onchange stands null and
           * its listeners keep their identity. */
          {
            const status = await navigator.permissions
              .query({ name: 'geolocation' });
            r.permOnchange = status.onchange === null
              ? 'null' : String(status.onchange);
            let n = 0; const fn = () => { n += 1; };
            status.addEventListener('change', fn);
            status.addEventListener('change', fn);
            status.dispatchEvent(new Event('change'));
            r.permDup = n;
            status.removeEventListener('change', fn);
            status.dispatchEvent(new Event('change'));
            r.permAfterRemove = n;
          }
          /* AudioContext sinkId: a device this document never
           * handed out is refused as setSinkId refuses it; the
           * empty and none forms stand. */
          {
            const probe = (opts) => {
              try {
                const ctx = new AudioContext(opts);
                const value = ctx.sinkId;
                ctx.close();
                return 'ok:' + JSON.stringify(value);
              } catch (err) { return 'throw:' + err.name; }
            };
            r.audioBogus = probe({ sinkId: 'bogus-device-id' });
            r.audioNumber = probe({ sinkId: 12345 });
            r.audioEmpty = probe({ sinkId: '' });
            r.audioNone = probe({ sinkId: { type: 'none' } });
            r.audioNull = probe({ sinkId: null });
          }
          /* Protocol handlers: unregister is judged as register
           * is, against the site's own origin. */
          {
            const probe = (label, fn) => {
              try { fn(); return label + ':ok'; }
              catch (err) { return label + ':' + err.name; }
            };
            r.proto = [
              probe('reg-ok', () => navigator
                .registerProtocolHandler('mailto',
                  fixture + '/?q=%s')),
              probe('unreg-ok', () => navigator
                .unregisterProtocolHandler('mailto',
                  fixture + '/?q=%s')),
              probe('unreg-bad-scheme', () => navigator
                .unregisterProtocolHandler('ht tp',
                  fixture + '/?q=%s')),
              probe('unreg-notallow', () => navigator
                .unregisterProtocolHandler('foo',
                  fixture + '/?q=%s')),
              probe('unreg-no-s', () => navigator
                .unregisterProtocolHandler('mailto', fixture + '/')),
              probe('unreg-xorigin', () => navigator
                .unregisterProtocolHandler('mailto',
                  'https://example.com/?q=%s')),
              probe('unreg-missing', () => navigator
                .unregisterProtocolHandler()),
              probe('reg-missing', () => navigator
                .registerProtocolHandler()),
            ];
          }
          /* Workers: listener identity inside a dedicated and a
           * shared worker, and performance entries naming the
           * site's addresses on the toJSON route as well. */
          {
            const src = '(async () => {' +
              'let n = 0; const fn = () => { n += 1; };' +
              "addEventListener('message', fn);" +
              "addEventListener('message', fn);" +
              "try { await fetch('/'); } catch (err) {}" +
              'try {' +
              '  const u = URL.createObjectURL(new Blob(' +
              "    ['self.__x = 1'], { type: 'text/javascript' }));" +
              '  importScripts(u);' +
              '} catch (err) {}' +
              'await new Promise((res) => setTimeout(res, 300));' +
              'postMessage({ count: n,' +
              '  json: performance.getEntries()' +
              '    .map((e) => e.toJSON().name) });' +
              '})();';
            const url = URL.createObjectURL(
              new Blob([src], { type: 'text/javascript' }));
            const worker = new Worker(url);
            const msg = await new Promise((resolve) => {
              worker.onmessage = (e) => resolve(e.data);
              setTimeout(() => worker.postMessage('hi'), 100);
              setTimeout(() => resolve('timeout'), 8000);
            });
            r.worker = msg;
            worker.terminate();
            URL.revokeObjectURL(url);
          }
          {
            const src = 'onconnect = (e) => {' +
              '  const port = e.ports[0];' +
              '  let n = 0; const fn = () => { n += 1; };' +
              "  port.addEventListener('message', fn);" +
              "  port.addEventListener('message', fn);" +
              '  port.start();' +
              '  setTimeout(() => port.postMessage({ count: n }), 100);' +
              '};';
            const url = URL.createObjectURL(
              new Blob([src], { type: 'text/javascript' }));
            try {
              const shared = new SharedWorker(url);
              r.shared = await new Promise((resolve) => {
                shared.port.onmessage = (e) => resolve(e.data);
                shared.port.start();
                shared.port.postMessage('hi');
                setTimeout(() => resolve('timeout'), 8000);
              });
            } catch (err) {
              r.shared = 'throw:' + err.name;
            }
            URL.revokeObjectURL(url);
          }
          await sleep(50);
          return r;
        }, fixtureBase);

        assert.equal(out.dup, 1, 'a duplicate add fires once');
        assert.equal(out.dupAfterRemove, 1,
          'one removal takes the registration off');
        assert.equal(out.captureAfterBubbleRemove, 1,
          'a bubble removal leaves a capture registration');
        assert.equal(out.captureAfterCaptureRemove, 1,
          'the capture removal then takes it off');
        assert.equal(out.passiveOnceDup, 2,
          'a duplicate naming another passive and once stands ' +
          'as the first registration');
        assert.equal(out.passiveOnceAfterRemove, 2,
          'and one removal takes it off');
        assert.equal(out.onceReaddRemove, 1,
          'a once registration that fired leaves no stale entry ' +
          'to swallow a later removal');
        assert.equal(out.signalReaddRemove, 0,
          'an aborted registration leaves no stale entry either');
        assert.equal(out.permOnchange, 'null',
          'PermissionStatus onchange stands null');
        assert.equal(out.permDup, 1,
          'a PermissionStatus duplicate add fires once');
        assert.equal(out.permAfterRemove, 1,
          'and one removal takes it off');
        assert.equal(out.audioBogus, 'throw:NotFoundError',
          'an AudioContext sinkId never handed out is refused');
        assert.equal(out.audioNumber, 'throw:NotFoundError',
          'a numeric sinkId is judged as the string it names');
        assert.equal(out.audioEmpty, 'ok:""',
          'an empty sinkId stands');
        assert.ok(out.audioNone.startsWith('ok:'),
          'the none sink form stands: ' + out.audioNone);
        assert.equal(out.audioNull, 'throw:TypeError',
          'a null sinkId is refused in the native words');
        assert.deepEqual(out.proto, [
          'reg-ok:ok', 'unreg-ok:ok',
          'unreg-bad-scheme:SecurityError',
          'unreg-notallow:SecurityError',
          'unreg-no-s:SyntaxError',
          'unreg-xorigin:SecurityError',
          'unreg-missing:TypeError',
          'reg-missing:TypeError',
        ], 'unregisterProtocolHandler is judged as register ' +
          'is: ' + JSON.stringify(out.proto));
        assert.equal(out.worker.count, 1,
          'a dedicated worker duplicate add fires once: ' +
          JSON.stringify(out.worker));
        assert.ok(out.worker.json.length > 0 &&
          out.worker.json.every((name) =>
            name.startsWith(fixtureBase) ||
            name.startsWith('blob:' + fixtureBase)),
          'worker performance entries name the site on the ' +
          'toJSON route: ' + JSON.stringify(out.worker.json));
        assert.equal(out.shared.count, 1,
          'a shared worker duplicate add fires once: ' +
          JSON.stringify(out.shared));

        /* beforeunload: a duplicate registration fires once
         * and reports once; a signal registration aborted and
         * registered again is a fresh entry; the property
         * handler stands registered natively and a body
         * attribute handler reads back through it. */
        const bu = {};
        const buPhase = async (name, fn) => {
          bu[name] = await frame.evaluate(fn);
          bu[name + 'Present'] = await present();
        };
        await buPhase('dup', async () => {
          window.__t91 = { n: 0 };
          window.__t91.fn = () => { window.__t91.n += 1; };
          window.addEventListener('beforeunload', window.__t91.fn);
          window.addEventListener('beforeunload', window.__t91.fn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return window.__t91.n;
        });
        await buPhase('dupRemoved', async () => {
          window.removeEventListener('beforeunload',
            window.__t91.fn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return window.__t91.n;
        });
        await buPhase('signal', async () => {
          const t = window.__t91;
          t.signalN = 0;
          t.signalFn = () => { t.signalN += 1; };
          t.controller = new AbortController();
          window.addEventListener('beforeunload', t.signalFn,
            { signal: t.controller.signal });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await buPhase('signalAborted', async () => {
          const t = window.__t91;
          t.controller.abort();
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.signalN;
        });
        await buPhase('signalReadded', async () => {
          const t = window.__t91;
          window.addEventListener('beforeunload', t.signalFn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.signalN;
        });
        await buPhase('signalReaddedRemoved', async () => {
          const t = window.__t91;
          window.removeEventListener('beforeunload', t.signalFn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.signalN;
        });
        await buPhase('handler', async () => {
          const t = window.__t91;
          t.handlerN = 0;
          window.onbeforeunload = () => { t.handlerN += 1; };
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.handlerN;
        });
        await buPhase('handlerCleared', async () => {
          window.onbeforeunload = null;
          await new Promise((r) => setTimeout(r, 100));
          return window.onbeforeunload;
        });
        await buPhase('bodyAttr', async () => {
          window.__t91.bodyN = 0;
          document.body.setAttribute('onbeforeunload',
            'window.__t91.bodyN += 1');
          const readback = typeof window.onbeforeunload;
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 300));
          return { readback, n: window.__t91.bodyN };
        });
        await buPhase('bodyAttrRemoved', async () => {
          document.body.removeAttribute('onbeforeunload');
          await new Promise((r) => setTimeout(r, 300));
          return window.onbeforeunload;
        });
        assert.equal(bu.dup, 1,
          'a duplicate beforeunload add fires once');
        assert.equal(bu.dupPresent, true,
          'and the shell report stands');
        assert.equal(bu.dupRemoved, 1,
          'one removal takes it off');
        assert.equal(bu.dupRemovedPresent, false,
          'and the report leaves with it');
        assert.equal(bu.signalPresent, true,
          'a signal beforeunload handler reports');
        assert.equal(bu.signalAborted, 0,
          'an aborted handler does not fire');
        assert.equal(bu.signalAbortedPresent, false,
          'and leaves the report on abort');
        assert.equal(bu.signalReadded, 1,
          'registering again after abort is a fresh entry');
        assert.equal(bu.signalReaddedPresent, true,
          'and reports again');
        assert.equal(bu.signalReaddedRemoved, 1,
          'and its removal takes it off');
        assert.equal(bu.signalReaddedRemovedPresent, false,
          'and leaves the report');
        assert.equal(bu.handler, 1,
          'the onbeforeunload handler fires on dispatch');
        assert.equal(bu.handlerPresent, true,
          'and reports to the shell');
        assert.equal(bu.handlerCleared, null,
          'clearing it reads back null');
        assert.equal(bu.handlerClearedPresent, false,
          'and leaves the report');
        assert.deepEqual(bu.bodyAttr, { readback: 'function', n: 1 },
          'a body attribute handler reads back through ' +
          'onbeforeunload and fires');
        assert.equal(bu.bodyAttrPresent, true,
          'and reports to the shell');
        assert.equal(bu.bodyAttrRemoved, null,
          'removing the attribute reads back null');
        assert.equal(bu.bodyAttrRemovedPresent, false,
          'and leaves the report');

        /* A cross-origin frame facade carries no readable
         * real origin and stands in the cross-origin shape;
         * an exact targetOrigin naming it still delivers,
         * through the registry, and another origin does not. */
        await frame.evaluate(async (other) => {
          window.__msgs = [];
          window.addEventListener('message', (e) => {
            window.__msgs.push(e.data + ':' + e.origin);
          });
          const el = document.createElement('iframe');
          el.id = 't91-child';
          el.src = other + '/';
          document.body.append(el);
          await new Promise((resolve) => {
            el.onload = resolve;
            setTimeout(resolve, 5000);
          });
          await new Promise((r) => setTimeout(r, 300));
        }, otherBase);
        const child = page.frames()
          .find((f) => f.parentFrame() === frame &&
            f.name() === 't91-child');
        assert.ok(child, 'the cross-origin child frame stands');
        await child.evaluate(() => {
          window.__msgs = [];
          window.addEventListener('message', (e) => {
            window.__msgs.push(e.data + ':' + e.origin);
          });
        });
        const facade = await frame.evaluate(() => {
          const w = document.querySelector('#t91-child')
            .contentWindow;
          const probe = (fn) => {
            try { return String(fn()); }
            catch (err) { return 'throw:' + err.name; }
          };
          return {
            realOrigin: probe(() => w.__yoroxyRealOrigin),
            ownKeysHas: Reflect.ownKeys(w)
              .includes('__yoroxyRealOrigin'),
            ctor: probe(() => w.constructor),
            proto: probe(() => Object.getPrototypeOf(w)),
            instanceofWindow: probe(() => w instanceof Window),
            instanceofObject: probe(() => w instanceof Object),
            toString: Object.prototype.toString.call(w),
          };
        });
        assert.deepEqual(facade, {
          realOrigin: 'undefined',
          ownKeysHas: false,
          ctor: 'throw:SecurityError',
          proto: 'null',
          instanceofWindow: 'false',
          instanceofObject: 'false',
          toString: '[object Object]',
        }, 'the cross-origin facade shape stands: ' +
          JSON.stringify(facade));
        await frame.evaluate((other) => {
          const script = document.createElement('script');
          script.textContent =
            'document.querySelector("#t91-child")' +
            '.contentWindow.postMessage("exact", ' +
            JSON.stringify(other) + ');' +
            'document.querySelector("#t91-child")' +
            '.contentWindow.postMessage("wrong", ' +
            '"https://example.com");';
          document.body.append(script);
        }, otherBase);
        await child.waitForFunction(
          () => window.__msgs.length > 0, null,
          { timeout: 5000 }).catch(() => {});
        await new Promise((r) => setTimeout(r, 500));
        const childMsgs = await child.evaluate(() => window.__msgs);
        assert.deepEqual(childMsgs, ['exact:' + fixtureBase],
          'an exact targetOrigin delivers to the facade ' +
          'recipient and another origin does not: ' +
          JSON.stringify(childMsgs));

        /* A window.open handle and the popup's opener facade
         * carry no readable real origin either, and exact
         * targetOrigin delivery stands both ways. */
        await frame.click('#open-ret');
        await waitForTabCount(page, 2);
        const popup = await activeFrame(page);
        await popup.waitForFunction(
          () => window.opener !== null, null, { timeout: 10000 });
        await popup.evaluate(() => {
          window.__msgs = [];
          window.addEventListener('message', (e) => {
            window.__msgs.push(e.data + ':' + e.origin);
          });
        });
        const openerShape = await popup.evaluate(() => {
          const w = window.opener;
          const probe = (fn) => {
            try { return String(fn()); }
            catch (err) { return 'throw:' + err.name; }
          };
          return {
            realOrigin: probe(() => w.__yoroxyRealOrigin),
            ownKeysHas: Reflect.ownKeys(w)
              .includes('__yoroxyRealOrigin'),
            ctor: probe(() => w.constructor),
            proto: probe(() => Object.getPrototypeOf(w)),
            instanceofWindow: probe(() => w instanceof Window),
          };
        });
        assert.deepEqual(openerShape, {
          realOrigin: 'undefined',
          ownKeysHas: false,
          ctor: 'throw:SecurityError',
          proto: 'null',
          instanceofWindow: 'false',
        }, 'the opener facade shape stands: ' +
          JSON.stringify(openerShape));
        await popup.evaluate((fixture) => {
          const script = document.createElement('script');
          script.textContent =
            'window.opener.postMessage("from-popup", ' +
            JSON.stringify(fixture) + ');' +
            'window.opener.postMessage("wrong", ' +
            '"https://example.com");';
          document.body.append(script);
        }, fixtureBase);
        await page.click('.tab:nth-child(1)');
        const openerFrame = await activeFrame(page);
        const handleShape = await openerFrame.evaluate(() => {
          const w = window.__w;
          const probe = (fn) => {
            try { return String(fn()); }
            catch (err) { return 'throw:' + err.name; }
          };
          return {
            realOrigin: probe(() => w.__yoroxyRealOrigin),
            ownKeysHas: Reflect.ownKeys(w)
              .includes('__yoroxyRealOrigin'),
            ctorName: probe(() => w.constructor.name),
            ctorIsWindow: probe(() => w.constructor === Window),
            instanceofWindow: probe(() => w instanceof Window),
            toString: Object.prototype.toString.call(w),
          };
        });
        assert.deepEqual(handleShape, {
          realOrigin: 'undefined',
          ownKeysHas: false,
          ctorName: 'Window',
          ctorIsWindow: 'false',
          instanceofWindow: 'false',
          toString: '[object Window]',
        }, 'the handle facade shape stands: ' +
          JSON.stringify(handleShape));
        await openerFrame.evaluate((fixture) => {
          const script = document.createElement('script');
          script.textContent =
            'window.__w.postMessage("to-popup", ' +
            JSON.stringify(fixture) + ');' +
            'window.__w.postMessage("wrong", ' +
            '"https://example.com");';
          document.body.append(script);
        }, fixtureBase);
        await new Promise((r) => setTimeout(r, 800));
        const parentMsgs = await openerFrame
          .evaluate(() => window.__msgs);
        assert.deepEqual(parentMsgs, ['from-popup:' + fixtureBase],
          'the opener facade delivers on an exact ' +
          'targetOrigin only: ' + JSON.stringify(parentMsgs));
        const popupMsgs = await popup.evaluate(() => window.__msgs);
        assert.deepEqual(popupMsgs, ['to-popup:' + fixtureBase],
          'the handle facade delivers on an exact ' +
          'targetOrigin only: ' + JSON.stringify(popupMsgs));

        await assertNoDirect(direct, 600,
          'no NEW-T91 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T93: devicechange, watch timeout, PermissionStatus, payment snapshot and hidden spoof stand', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T93', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);

        /* Held events before any allowance: the media
         * devicechange, and a synthetic gamepadconnected with
         * no gamepad present, which also asks for nothing. */
        const held = await frame.evaluate(async () => {
          const res = { device: 0, deviceHandler: 0, gamepad: 0 };
          window.__t93 = res;
          navigator.mediaDevices.addEventListener('devicechange',
            () => { res.device += 1; });
          navigator.mediaDevices.ondevicechange = () => {
            res.deviceHandler += 1;
          };
          navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
          addEventListener('gamepadconnected', () => {
            res.gamepad += 1;
          });
          dispatchEvent(new Event('gamepadconnected'));
          await new Promise((resolve) => setTimeout(resolve, 150));
          return { ...res };
        });
        assert.deepEqual(held,
          { device: 0, deviceHandler: 0, gamepad: 0 },
          'devicechange and gamepad events stand held: ' +
            JSON.stringify(held));
        assert.equal(await promptVisible(page), false,
          'a synthetic gamepad event with no gamepad asks nothing');

        /* A watch timeout covers the shell wait: the timeout
         * error stands while the prompt is still up, and the
         * block after it is a second error. */
        await frame.evaluate(() => {
          window.__t93.watch = [];
          window.__t93.watchId = navigator.geolocation.watchPosition(
            () => window.__t93.watch.push('success'),
            (err) => window.__t93.watch.push('error:' + err.code),
            { timeout: 300 });
        });
        await frame.waitForFunction(
          () => window.__t93.watch.includes('error:3'),
          null, { timeout: 15000, polling: 50 });
        assert.equal(await promptVisible(page), true,
          'the geolocation prompt still stands at the timeout');
        await decide(page, 'block');
        await frame.waitForFunction(
          () => window.__t93.watch.length >= 2,
          null, { timeout: 15000, polling: 50 });
        const watch = await frame.evaluate(() => {
          navigator.geolocation.clearWatch(window.__t93.watchId);
          return window.__t93.watch;
        });
        assert.deepEqual(watch, ['error:3', 'error:1'],
          'timeout then denial: ' + JSON.stringify(watch));

        /* A PermissionStatus facade follows a shell decision
         * for its feature in this document. */
        const permBefore = await frame.evaluate(async () => {
          const status = await navigator.permissions
            .query({ name: 'camera' });
          window.__t93.camStatus = status;
          window.__t93.camChanges = [];
          status.addEventListener('change', () => {
            window.__t93.camChanges.push(status.state);
          });
          return status.state;
        });
        assert.equal(permBefore, 'prompt',
          'camera query answers prompt before a decision');
        const gum = frame.evaluate(async () => {
          try {
            const stream = await navigator.mediaDevices
              .getUserMedia({ video: true });
            stream.getTracks().forEach((track) => track.stop());
            return 'ok';
          } catch (err) { return err.name; }
        });
        await decide(page, 'block');
        assert.equal(await gum, 'NotAllowedError',
          'the blocked camera request is refused');
        await frame.waitForFunction(
          () => window.__t93.camStatus.state === 'denied',
          null, { timeout: 15000, polling: 50 });
        const camChanges = await frame.evaluate(
          () => window.__t93.camChanges);
        assert.deepEqual(camChanges, ['denied'],
          'the facade fires change for the decision: ' +
            JSON.stringify(camChanges));

        /* A payment detail under a spoofed Blob
         * Symbol.hasInstance is still snapshotted: the
         * URL-form modifier's host is named in the prompt. */
        await frame.evaluate(() => {
          Object.defineProperty(Blob, Symbol.hasInstance,
            { value: () => true, configurable: true });
          try {
            window.__t93.pay = new PaymentRequest(
              [{ supportedMethods: 'basic-card' }],
              {
                total: { label: 'x',
                  amount: { currency: 'USD', value: '1.00' } },
                modifiers: [{
                  supportedMethods: 'https://pay.example.com/method',
                  total: { label: 'x',
                    amount: { currency: 'USD', value: '1.00' } },
                }],
              });
          } finally {
            delete Blob[Symbol.hasInstance];
          }
        });
        const canPay = frame.evaluate(async () => {
          try { return 'can:' + await window.__t93.pay.canMakePayment(); }
          catch (err) { return 'canThrow:' + err.name; }
        });
        await page.ui.waitForSelector('#permission-dialog',
          { state: 'visible', timeout: 15000 });
        const payText = await page.ui.textContent('#permission-dialog');
        assert.ok(payText.includes('pay.example.com'),
          'the prompt names the payment method host: ' + payText);
        await decide(page, 'allow');
        assert.ok((await canPay).startsWith('can'),
          'the allowed check settles');

        /* An alternating modifiers getter on a thenable
         * detail is frozen by the snapshot: the URL-form
         * modifier never reaches the native request, so no
         * prompt stands for a host the request does not name. */
        await frame.evaluate(() => {
          let reads = 0;
          const details = {
            total: { label: 'x',
              amount: { currency: 'USD', value: '1.00' } },
            then: () => {},
            get modifiers() {
              reads += 1;
              return reads <= 4 ? [] : [{
                supportedMethods: 'https://pay.example.com/method',
                total: { label: 'x',
                  amount: { currency: 'USD', value: '1.00' } },
              }];
            },
          };
          window.__t93.pay2 = new PaymentRequest(
            [{ supportedMethods: 'basic-card' }], details);
        });
        const canPay2 = frame.evaluate(async () => {
          try {
            return 'can:' + await window.__t93.pay2.canMakePayment();
          } catch (err) { return 'canThrow:' + err.name; }
        });
        await page.waitForTimeout(1000);
        assert.equal(await promptVisible(page), false,
          'no prompt for a modifier the snapshot froze out');
        assert.ok((await canPay2).startsWith('can'),
          'the frozen check settles');

        /* The device list's allowance lets devicechange
         * through to the listener and the handler. */
        const enumerate = frame.evaluate(async () => {
          const devices = await navigator.mediaDevices
            .enumerateDevices();
          return devices.length;
        });
        await decide(page, 'allow');
        assert.equal(typeof await enumerate, 'number',
          'the allowed device list answers');
        const deviceAfter = await frame.evaluate(async () => {
          navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
          await new Promise((resolve) => setTimeout(resolve, 150));
          return {
            device: window.__t93.device,
            deviceHandler: window.__t93.deviceHandler,
          };
        });
        assert.deepEqual(deviceAfter, { device: 1, deviceHandler: 1 },
          'devicechange reaches the page after the allowance: ' +
            JSON.stringify(deviceAfter));

        /* A background tab's dialog stands suppressed under a
         * document.hidden / visibilityState the page defines. */
        const dialogs = [];
        page.on('dialog', async (dialog) => {
          dialogs.push(dialog.message());
          await dialog.dismiss();
        });
        await page.click('#new-tab-btn');
        await page.waitForTimeout(600);
        const hidden = await frame.evaluate(() => {
          const before = {
            hidden: document.hidden, vs: document.visibilityState,
          };
          Object.defineProperty(document, 'hidden',
            { value: false, configurable: true });
          Object.defineProperty(document, 'visibilityState',
            { value: 'visible', configurable: true });
          alert('t93');
          const after = 'returned';
          delete document.hidden;
          delete document.visibilityState;
          return { before, after };
        });
        assert.deepEqual(hidden, {
          before: { hidden: true, vs: 'hidden' }, after: 'returned',
        }, 'the background document reads hidden and the dialog ' +
          'returns suppressed: ' + JSON.stringify(hidden));
        assert.deepEqual(dialogs, [],
          'no native dialog stands from the background tab');

        await assertNoDirect(direct, 600,
          'no NEW-T93 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T97: forged Promise, execCommand, reaction iframe, link planning, permission element and worker token stand', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        let realPageOpened = false;
        context.on('page', () => { realPageOpened = true; });
        await withFailureArtifacts('NEW-T97', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const cross = fixtureBase.includes('127.0.0.1')
            ? fixtureBase.replace('127.0.0.1', 'localhost')
            : fixtureBase.replace('localhost', '127.0.0.1');

          /* execCommand: a throwing createElement (once) and a
           * throwing getSelection must not make the wrapper
           * re-run insertImage / insertHTML / createLink with
           * the real address standing plain. */
          await makeEditor(frame, 't97-ed', 'linkme ', '__t97Log');
          await focusEditorEnd(frame, 't97-ed');
          const exec = await frame.evaluate((fixture) => {
            const ed = document.getElementById('t97-ed');
            const origCreate = document.createElement.bind(document);
            const armCreate = () => {
              let armed = true;
              document.createElement = (...args) => {
                if (armed && args[0] === 'template') {
                  armed = false;
                  throw new Error('t97 createElement');
                }
                return origCreate(...args);
              };
            };
            const disarm = () => { delete document.createElement; };
            const out = {};
            armCreate();
            out.insertImage = document.execCommand('insertImage',
              false, `${fixture}/icon.png?t97=image`);
            disarm();
            armCreate();
            out.insertHTML = document.execCommand('insertHTML',
              false, `<img src="${fixture}/icon.png?t97=html">`);
            disarm();
            ed.focus();
            const range = document.createRange();
            range.setStart(ed.firstChild, 0);
            range.setEnd(ed.firstChild, 6);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            const origSelection = window.getSelection;
            window.getSelection = () => {
              throw new Error('t97 getSelection');
            };
            try {
              out.createLink = document.execCommand('createLink',
                false, `${fixture}/p2?t97=link`);
            } finally {
              window.getSelection = origSelection;
            }
            out.imgs = [...ed.querySelectorAll('img')]
              .map((img) => img.getAttribute('src'));
            out.link = ed.querySelector('a')?.getAttribute('href');
            return out;
          }, fixtureBase);
          assert.deepEqual(exec, {
            insertImage: true,
            insertHTML: true,
            createLink: true,
            imgs: [`${fixtureBase}/icon.png?t97=image`,
              `${fixtureBase}/icon.png?t97=html`],
            link: `${fixtureBase}/p2?t97=link`,
          }, 'execCommand rewrites stand: ' + JSON.stringify(exec));
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const destinations = raw
              .filter((entry) =>
                entry.ancestors.includes('t97-ed') &&
                (entry.attrs.href || entry.attrs.src))
              .map((entry) => entry.attrs.href || entry.attrs.src);
            assert.ok(destinations.length >= 3,
              `editor destinations were read: ${destinations}`);
            for (const value of destinations) {
              assert.ok(value.includes('/sj/'),
                `an editor destination stands proxied: ${value}`);
            }
          }
          await assertNoDirect(direct, 600,
            'execCommand makes no direct request');

          /* Named cross-site iframes inserted from custom
           * element reactions: the named property answers the
           * judged facade in the inserting task, and a
           * reference saved there never reads the document. */
          const reaction = await frame.evaluate(async (crossBase) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const readable = (ref) => {
              try {
                const doc = ref && ref.document;
                return !!(doc && doc.documentElement);
              } catch { return false; }
            };
            const out = { moveBefore: typeof document.body.moveBefore };
            const variants = [
              ['rxa', (_el) => {
                const f = document.createElement('iframe');
                f.name = 'rxa';
                f.src = `${crossBase}/p2?rx=a`;
                document.body.appendChild(f);
                return window.rxa;
              }],
              ['rxb', (el) => {
                el.innerHTML =
                  `<iframe name="rxb" src="${crossBase}/p2?rx=b"></iframe>`;
                return window.rxb;
              }],
              ['rxd', (_el) => {
                const holder = document.createElement('div');
                const f = document.createElement('iframe');
                f.name = 'rxd';
                f.src = `${crossBase}/p2?rx=d`;
                holder.appendChild(f);
                document.body.appendChild(holder);
                return window.rxd;
              }],
              ['rxe', (el) => {
                const f = document.createElement('iframe');
                f.name = 'rxe';
                f.src = `${crossBase}/p2?rx=e`;
                el.appendChild(f);
                return window.rxe;
              }],
              ['rxi', (_el) => {
                const f = document.createElement('iframe');
                f.src = `${crossBase}/p2?rx=i`;
                document.body.appendChild(f);
                f.name = 'rxi';
                return window.rxi;
              }],
            ];
            for (const [name, insert] of variants) {
              let saved;
              const tag = `x-t97-${name}`;
              customElements.define(tag, class extends HTMLElement {
                connectedCallback() { saved = insert(this); }
              });
              document.body.appendChild(document.createElement(tag));
              out[name] = {
                sameTask: readable(saved),
                after: readable(window[name]),
                saved,
              };
            }
            /* moveBefore and an attributeChangedCallback
             * inserting a named frame stand judged too. */
            const holderM = document.createElement('div');
            const fm = document.createElement('iframe');
            fm.name = 'rxm';
            fm.src = `${crossBase}/p2?rx=m`;
            holderM.appendChild(fm);
            document.body.appendChild(holderM);
            document.body.moveBefore(holderM,
              document.body.firstChild);
            out.rxm = {
              sameTask: readable(window.rxm),
              after: readable(window.rxm),
              saved: window.rxm,
            };
            let savedG;
            customElements.define('x-t97-rxg', class extends HTMLElement {
              static observedAttributes = ['data-go'];
              attributeChangedCallback() {
                const f = document.createElement('iframe');
                f.name = 'rxg';
                f.src = `${crossBase}/p2?rx=g`;
                document.body.appendChild(f);
                savedG = window.rxg;
              }
            });
            const elG = document.createElement('x-t97-rxg');
            document.body.appendChild(elG);
            elG.setAttribute('data-go', '1');
            out.rxg = {
              sameTask: readable(savedG),
              after: readable(window.rxg),
              saved: savedG,
            };
            await wait(1200);
            for (const name of Object.keys(out)) {
              if (name === 'moveBefore') continue;
              out[name].loaded = readable(out[name].saved);
              out[name].loadedNamed = readable(window[name]);
              delete out[name].saved;
            }
            return out;
          }, cross);
          for (const [name, seen] of Object.entries(reaction)) {
            if (name === 'moveBefore') continue;
            /* The initial blank document stands readable, as
             * a browser answers it; what must not stand is a
             * reference saved in the inserting task reading
             * the committed cross-origin document. */
            assert.equal(seen.loaded, false,
              `reaction iframe ${name} saved reference ` +
              'stands judged after load');
            assert.equal(seen.loadedNamed, false,
              `reaction iframe ${name} named property ` +
              'stands judged after load');
          }

          /* Permission elements with spoofed shape / remove. */
          const permissionEls = await frame.evaluate(async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const out = {};
            const spoof = (el) => {
              el.remove = () => {};
              Object.defineProperty(el, 'localName',
                { value: 'div', configurable: true });
              return el;
            };
            const cam = spoof(document.createElement('camera'));
            document.body.appendChild(cam);
            out.direct = cam.isConnected;
            const holder = document.createElement('div');
            const geo = spoof(document.createElement('geolocation'));
            geo.setAttribute('autolocate', '');
            holder.appendChild(geo);
            document.body.appendChild(holder);
            out.nested = geo.isConnected;
            const holder2 = document.createElement('div');
            holder2.querySelectorAll = () => [];
            const mic = spoof(document.createElement('microphone'));
            holder2.appendChild(mic);
            document.body.appendChild(holder2);
            out.hiddenScan = mic.isConnected;
            await wait(300);
            out.directLater = cam.isConnected;
            out.nestedLater = geo.isConnected;
            out.hiddenScanLater = mic.isConnected;
            return out;
          });
          assert.deepEqual(permissionEls, {
            direct: false, nested: false, hiddenScan: false,
            directLater: false, nestedLater: false,
            hiddenScanLater: false,
          }, 'spoofed permission elements stand removed: ' +
            JSON.stringify(permissionEls));

          /* Worker transport token capture through replaced
           * postMessage methods. */
          const workerCapture = await frame.evaluate(async () => {
            const out = {};
            const script = 'onmessage = (e) => postMessage("pong");';
            const url = URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' }));
            const captured = [];
            const origWorkerPost = Worker.prototype.postMessage;
            Worker.prototype.postMessage = function (message, transfer) {
              captured.push(message);
              return origWorkerPost.call(this, message, transfer);
            };
            let worker;
            try {
              worker = new Worker(url);
            } finally {
              Worker.prototype.postMessage = origWorkerPost;
            }
            out.dedicated = captured.filter((m) => m &&
              typeof m === 'object' &&
              '__yoroxyWorkerTransport' in m).length;
            out.dedicatedPong = await new Promise((resolve) => {
              const timer = setTimeout(() => resolve('timeout'), 5000);
              worker.onmessage = (e) => {
                clearTimeout(timer);
                resolve(e.data);
              };
              worker.postMessage('ping');
            });
            worker.terminate();
            if (typeof SharedWorker === 'function' &&
                typeof MessagePort === 'function') {
              const capturedShared = [];
              const origPortPost = MessagePort.prototype.postMessage;
              MessagePort.prototype.postMessage =
                function (message, transfer) {
                  capturedShared.push(message);
                  return origPortPost.call(this, message, transfer);
                };
              let shared;
              try {
                shared = new SharedWorker(url,
                  { name: 't97-shared' });
              } finally {
                MessagePort.prototype.postMessage = origPortPost;
              }
              out.shared = capturedShared.filter((m) => m &&
                typeof m === 'object' &&
                '__yoroxyWorkerTransport' in m).length;
              shared.port.close();
            }
            return out;
          });
          assert.equal(workerCapture.dedicated, 0,
            'no transport token through replaced Worker.postMessage');
          assert.equal(workerCapture.dedicatedPong, 'pong',
            'the dedicated worker still runs');
          if ('shared' in workerCapture) {
            assert.equal(workerCapture.shared, 0,
              'no transport token through replaced port postMessage');
          }

          /* A dictionary member getter is read once. */
          const dictReads = await frame.evaluate(() => {
            const host = document.createElement('div');
            let reads = 0;
            const init = {
              get mode() { reads++; return 'open'; },
            };
            host.attachShadow(init);
            return reads;
          });
          assert.equal(dictReads, 1,
            'the attachShadow mode getter is read once');

          /* Link / form planning with a throwing own
           * localName, and a detached link claiming to be
           * connected: shell tabs, never a real page. */
          await frame.evaluate((crossBase) => {
            const link = document.createElement('a');
            link.id = 't97-link';
            link.href = `${crossBase}/p2?t97=link`;
            link.target = '_blank';
            link.textContent = 't97 link';
            document.body.appendChild(link);
            Object.defineProperty(link, 'localName', {
              get() {
                if (window.__t97ArmLink) {
                  throw new Error('t97 localName');
                }
                return 'a';
              },
              configurable: true,
            });
            const form = document.createElement('form');
            form.id = 't97-form';
            form.action = `${crossBase}/p2?t97=form`;
            form.target = '_blank';
            const button = document.createElement('button');
            button.textContent = 't97 form';
            form.appendChild(button);
            document.body.appendChild(form);
            Object.defineProperty(form, 'localName', {
              get() {
                if (window.__t97ArmForm) {
                  throw new Error('t97 form localName');
                }
                return 'form';
              },
              configurable: true,
            });
          }, cross);
          let tabCount = (await tabsInfo(page)).length;
          await frame.evaluate((crossBase) => {
            const button = document.createElement('button');
            button.id = 't97-detached-button';
            button.textContent = 't97 detached';
            button.addEventListener('click', () => {
              const link = document.createElement('a');
              link.href = `${crossBase}/p2?t97=detached`;
              link.target = '_blank';
              Object.defineProperty(link, 'isConnected',
                { value: true, configurable: true });
              link.click();
            });
            document.body.appendChild(button);
          }, cross);
          await frame.click('#t97-detached-button');
          await waitForTabCount(page, tabCount + 1);
          tabCount++;
          await page.click('.tab:nth-child(1)');
          await frame.evaluate(() => { window.__t97ArmLink = true; });
          await frame.click('#t97-link');
          await waitForTabCount(page, tabCount + 1);
          tabCount++;
          await frame.evaluate(() => {
            window.__t97ArmForm = true;
            document.getElementById('t97-form').requestSubmit();
          });
          await waitForTabCount(page, tabCount + 1);
          await assertStable(() => realPageOpened, {
            windowMs: 600,
            expected: false,
            message: 'no real browser page opens in NEW-T97',
          });
          await assertNoDirect(direct, 600,
            'no NEW-T97 case reaches the fixture origin directly');
        });
      });
  });

  it('NEW-T100: style methods run, sandbox collection and CSS judging stand under replaced readers', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T100', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const div = document.createElement('div');
          document.body.appendChild(div);
          div.style.setProperty('color', 'red');
          res.inline = div.style.getPropertyValue('color');
          res.item = div.style.item(0);
          res.computed = getComputedStyle(div)
            .getPropertyValue('color');
          const extracted = div.style.setProperty;
          extracted('width', '3px');
          res.extracted = div.style.width;
          res.removed = div.style.removeProperty('color');
          const sheet = document.createElement('style');
          sheet.textContent = '.t100{color:blue}';
          document.head.appendChild(sheet);
          sheet.sheet.cssRules[0].style
            .setProperty('color', 'green');
          res.rule = sheet.sheet.cssRules[0].style
            .getPropertyValue('color');
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          document.body.appendChild(svg);
          svg.style.setProperty('opacity', '0.5');
          res.svg = svg.style.getPropertyValue('opacity');

          // A split Typed OM address, judged after the page
          // deletes the constructor the judging names.
          if (typeof CSSUnparsedValue === 'function' &&
              typeof CSSVariableReferenceValue === 'function') {
            const saved = window.CSSVariableReferenceValue;
            const ref = new CSSVariableReferenceValue('--p');
            delete window.CSSVariableReferenceValue;
            try {
              const value = new CSSUnparsedValue([
                'image-set("' + fixture + '/icon.png?kw=t100&q=',
                ref, ' " 1x)']);
              div.attributeStyleMap.set('background-image', value);
              res.splitAfterDelete = 'stood';
            } catch (err) {
              res.splitAfterDelete = 'err:' + err.name;
            } finally {
              window.CSSVariableReferenceValue = saved;
            }
          }

          // An embed load's internal fetch: a fetch the page
          // replaced is not handed the real address.
          const seen = [];
          const savedFetch = window.fetch;
          window.fetch = (...args) => {
            seen.push(String(args[0]));
            return Promise.reject(new Error('t100 fetch'));
          };
          const embed = document.createElement('embed');
          embed.id = 't100-embed';
          embed.setAttribute('src', fixture + '/icon.png?kw=t100-embed');
          embed.setAttribute('type', 'image/png');
          document.body.appendChild(embed);
          await wait(600);
          window.fetch = savedFetch;
          res.fetchSeen = seen;
          res.embedSrc = embed.getAttribute('src');

          // An escaped CSS address under a replaced parseInt.
          const savedParseInt = window.parseInt;
          window.parseInt = () => 0;
          const esc = document.createElement('div');
          esc.style.width = '10px';
          esc.style.height = '10px';
          document.body.appendChild(esc);
          esc.style.backgroundImage =
            'url(\\68ttps://' + new URL(fixture).host +
            '/icon.png?kw=t100-esc)';
          await wait(400);
          window.parseInt = savedParseInt;
          res.escapedBg = getComputedStyle(esc).backgroundImage;
          return res;
        }, fixtureBase);
        assert.equal(out.inline, 'red',
          'an inline declaration setProperty / getPropertyValue run');
        assert.equal(out.item, 'color',
          'an inline declaration item runs');
        assert.equal(out.computed, 'rgb(255, 0, 0)',
          'a computed declaration getPropertyValue runs');
        assert.equal(out.extracted, '3px',
          'an extracted style method runs on its declaration');
        assert.equal(out.removed, 'red',
          'an inline declaration removeProperty runs');
        assert.equal(out.rule, 'green',
          'a rule declaration setProperty / getPropertyValue run');
        assert.equal(out.svg, '0.5',
          'an SVG declaration setProperty / getPropertyValue run');
        if (out.splitAfterDelete !== undefined) {
          assert.equal(out.splitAfterDelete, 'err:TypeError',
            'a split Typed OM address is refused after ' +
            'CSSVariableReferenceValue is deleted');
        }
        assert.deepEqual(out.fetchSeen, [],
          'an embed load hands no address to a replaced fetch');
        assert.equal(out.embedSrc,
          fixtureBase + '/icon.png?kw=t100-embed',
          'the embed address reads back in real form');
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          const embedRaw = raw.find(
            (entry) => entry.attrs.id === 't100-embed');
          assert.ok(embedRaw &&
            embedRaw.attrs.src.startsWith('blob:'),
            'the embed load stands on a blob address raw: ' +
              JSON.stringify(embedRaw && embedRaw.attrs));
        }
        assert.ok(!out.escapedBg.includes(fixtureBase),
          'an escaped CSS address loads no real address: ' +
            out.escapedBg);

        // A sandboxed frame whose parent page replaced the
        // attribute readers the collection once answered
        // through: its pop-up stays blocked.
        const tabsBefore = (await tabsInfo(page)).length;
        await frame.evaluate((fixture) => {
          const origGet = Element.prototype.getAttribute;
          const origHas = Element.prototype.hasAttribute;
          const iframe = document.createElement('iframe');
          iframe.id = 't100-sandboxed';
          iframe.setAttribute('sandbox', '');
          iframe.setAttribute('allow', "camera 'none'");
          Element.prototype.getAttribute = function (name) {
            if (name === 'sandbox' || name === 'allow') {
              return null;
            }
            return origGet.call(this, name);
          };
          Element.prototype.hasAttribute = function (name) {
            if (name.startsWith('allow')) return false;
            return origHas.call(this, name);
          };
          iframe.setAttribute('src', fixture + '/inner');
          document.body.appendChild(iframe);
          window.__t100RestoreReaders = () => {
            Element.prototype.getAttribute = origGet;
            Element.prototype.hasAttribute = origHas;
          };
        }, fixtureBase);
        let child = null;
        await pollUntil(async () => {
          child = frame.childFrames().find(
            (f) => f.parentFrame() === frame);
          if (!child) return false;
          try {
            return await child.evaluate(
              () => document.readyState === 'complete' &&
                !!document.body &&
                document.body.textContent.length > 0);
          } catch { return false; }
        }, (ready) => ready === true,
        { timeoutMs: 15000, message: 'the sandboxed child loads' });
        await frame.evaluate(() => window.__t100RestoreReaders());
        const opened = await child.evaluate((fixture) => {
          const w = window.open(fixture + '/p2?t100=popup');
          return w === null ? 'null' : typeof w;
        }, fixtureBase);
        assert.equal(opened, 'null',
          'a sandboxed frame pop-up stays blocked under ' +
            'replaced attribute readers');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 600,
          expected: tabsBefore,
          message: 'no shell tab opens for the sandboxed pop-up',
        });
        await assertNoDirect(direct, 600,
          'no NEW-T100 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T101: CSS rewriting and the worker gate stand when reading the document base throws', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T101', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const cross = fixture.replace('127.0.0.1', 'localhost');
          const crossHost = cross.replace(/^https?:/, '');
          const res = {};
          const div = document.createElement('div');
          document.body.appendChild(div);
          const sheet = document.createElement('style');
          sheet.textContent =
            '@keyframes t101 { from { opacity: 1; } }' +
            '.t101 { animation: t101 1s; }';
          document.head.appendChild(sheet);
          const keyframes = sheet.sheet.cssRules[0];
          const origQuery = document.querySelector;
          document.querySelector = () => {
            throw new Error('t101 querySelector');
          };
          try {
            try {
              void document.baseURI;
              res.baseURI = 'read';
            } catch (err) {
              res.baseURI = 'threw';
            }
            div.style.setProperty('background-image',
              'url(' + cross + '/img.png?t101=decl)');
            div.style.setProperty('list-style-image',
              'url(' + crossHost + '/img.png?t101=proto)');
            keyframes.appendRule('to { background-image: url(' +
              cross + '/img.png?t101=keyframe); }');
            if (typeof CSS !== 'undefined' && CSS.registerProperty) {
              try {
                CSS.registerProperty({
                  name: '--t101',
                  syntax: '<image>',
                  inherits: false,
                  initialValue: 'url(' + cross + '/img.png?t101=prop)',
                });
                div.style.setProperty('border-image-source',
                  'var(--t101)');
                res.registered = 'yes';
              } catch (err) {
                res.registered = 'ERR ' + err.name;
              }
            }
            for (const [name, url] of [
              ['worker', cross + '/worker.js?t101=worker'],
              ['workerProto', crossHost + '/worker.js?t101=worker-proto'],
              ['shared', cross + '/worker.js?t101=shared'],
              ['sharedProto', crossHost + '/worker.js?t101=shared-proto'],
            ]) {
              try {
                const Ctor = name.startsWith('shared')
                  ? SharedWorker : Worker;
                const worker = new Ctor(url);
                if (worker.terminate) worker.terminate();
                if (worker.port) worker.port.close();
                res[name] = 'constructed';
              } catch (err) {
                res[name] = 'ERR ' + err.name;
              }
            }
            await new Promise((r) => setTimeout(r, 800));
          } finally {
            document.querySelector = origQuery;
          }
          return res;
        }, fixtureBase);
        assert.equal(out.baseURI, 'threw',
          'the replaced querySelector makes the base read throw');
        for (const name of ['worker', 'workerProto', 'shared',
          'sharedProto']) {
          assert.equal(out[name], 'ERR SecurityError',
            name + ' cross-origin is refused');
        }
        await assertNoDirect(direct, 600,
          'no NEW-T101 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T102: a failed download, embed and object load report their failure', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T102', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        await frame.evaluate((fixture) => {
          window.__t102Unhandled = [];
          window.addEventListener('unhandledrejection', (ev) => {
            window.__t102Unhandled.push(
              String(ev.reason && ev.reason.message || ev.reason));
          });
          window.__t102Errors = { embed: 0, object: 0 };
          const embed = document.createElement('embed');
          embed.id = 't102-embed';
          embed.type = 'application/octet-stream';
          embed.addEventListener('error', () => {
            window.__t102Errors.embed++;
          });
          embed.src = fixture + '/no-such-t102.bin';
          document.body.appendChild(embed);
          const object = document.createElement('object');
          object.id = 't102-object';
          object.type = 'application/octet-stream';
          object.addEventListener('error', () => {
            window.__t102Errors.object++;
          });
          object.data = fixture + '/no-such-t102.bin';
          document.body.appendChild(object);
          const link = document.createElement('a');
          link.id = 't102-download';
          link.href = fixture + '/no-such-t102-download.bin';
          link.download = 't102.bin';
          link.textContent = 'download';
          document.body.appendChild(link);
          window.__t102Meta = new MediaMetadata({
            title: 't102',
            artwork: [{ src: fixture + '/no-such-t102.png' }],
          });
        }, fixtureBase);
        await pollUntil(
          () => frame.evaluate(() => window.__t102Errors),
          (errors) => errors.embed >= 1 && errors.object >= 1,
          { timeoutMs: 15000,
            message: 'the embed and object loads fire error' });
        await frame.click('#t102-download');
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('Download failed'),
          null, { timeout: 15000, polling: 100 });
        const out = await frame.evaluate(async (fixture) => {
          window.__t102Meta.artwork =
            [{ src: fixture + '/icon.png?t102=retry' }];
          await new Promise((r) => setTimeout(r, 800));
          return {
            unhandled: window.__t102Unhandled,
            errors: window.__t102Errors,
          };
        }, fixtureBase);
        assert.deepEqual(out.unhandled, [],
          'no failure stands as an unhandled rejection');
        assert.equal(out.errors.embed, 1,
          'the embed load fires error once');
        assert.equal(out.errors.object, 1,
          'the object load fires error once');
        await assertNoDirect(direct, 600,
          'no NEW-T102 case reaches the fixture origin directly');
      });
    });
  });
  it('NEW-T103: deep cssText overflows synchronously, Notification conversion throws, DownloadURL comes off', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T103', page, async () => {
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(fixtureBase)) direct.push(req.url());
        });
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const el = document.createElement('div');
          document.body.append(el);
          el.style.cssText =
            'background-image: url(' + fixture + '/css-text.png);' +
            'width: 1px;';
          res.cssTextReadback = el.style.cssText;
          const deep = 'background: ' + 'var(--a,'.repeat(8000) +
            'url(' + fixture + '/deep-css-text.png)' +
            ')'.repeat(8000) + ';';
          try {
            el.style.cssText = deep;
            res.deepCssText = 'returned';
          } catch (err) {
            res.deepCssText = err.name;
          }
          res.cssTextAfterDeep = el.style.cssText;
          try {
            el.style.background = 'var(--a,'.repeat(8000) +
              'url(' + fixture + '/deep-background.png)' +
              ')'.repeat(8000);
            res.deepBackground = 'returned';
          } catch (err) {
            res.deepBackground = err.name;
          }
          res.alive = 1 + 1;

          const throwing = () => ({
            toString() { throw new Error('convert-boom'); },
          });
          const cases = {
            iconThrow: { icon: throwing() },
            iconSymbol: { icon: Symbol('x') },
            bodyThrow: { body: throwing() },
            actionIconThrow: {
              actions: [{ action: 'a', title: 't', icon: throwing() }],
            },
          };
          res.notification = {};
          for (const [name, opts] of Object.entries(cases)) {
            try {
              new Notification('t103-' + name, opts);
              res.notification[name] = 'constructed';
            } catch (err) {
              res.notification[name] = err.name + ': ' + err.message;
            }
          }

          const drag = document.createElement('div');
          drag.draggable = true;
          drag.textContent = 'drag';
          document.body.append(drag);
          drag.addEventListener('dragstart', (ev) => {
            ev.dataTransfer.setData('DownloadURL',
              'application/octet-stream:f.bin:' + fixture + '/f.bin');
            ev.dataTransfer.setData('text/plain', 'hello');
            Object.defineProperty(ev.dataTransfer, 'clearData', {
              value() { throw new Error('clear-boom'); },
              configurable: true,
            });
          });
          const dt = new DataTransfer();
          drag.dispatchEvent(new DragEvent('dragstart', {
            bubbles: true, cancelable: true, dataTransfer: dt,
          }));
          res.dragTypes = [...dt.types];
          await new Promise((r) => setTimeout(r, 500));
          return res;
        }, fixtureBase);
        assert.ok(out.cssTextReadback.includes(
          fixtureBase + '/css-text.png'),
          'ordinary cssText reads back in real form: ' +
            out.cssTextReadback);
        assert.equal(out.deepCssText, 'RangeError',
          'deep cssText overflows on the assignment stack');
        assert.equal(out.deepBackground, 'RangeError',
          'deep background overflows the same way');
        assert.equal(out.cssTextAfterDeep, out.cssTextReadback,
          'the deep cssText assignment stored nothing');
        assert.equal(out.alive, 2, 'the tab stands alive after it');
        for (const [name, result] of Object.entries(out.notification)) {
          assert.notEqual(result, 'constructed',
            name + ' throws from the constructor: ' + result);
        }
        assert.ok(!out.dragTypes.includes('DownloadURL'),
          'DownloadURL comes off despite the replaced clearData: ' +
            out.dragTypes.join(','));
        await assertNoDirect(direct, 600,
          'no NEW-T103 case reaches the fixture origin directly');
      });
    });
  });
});
