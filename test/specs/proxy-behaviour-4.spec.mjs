/*
 * Proxied-page behaviour coverage, part 4 of 4 (the spec is
 * split across files so each fits the runner's per-file
 * budget):
 *   NEW-T62  a worker's FontFace loads through the proxy -
 *            dedicated, module, shared, script and
 *            sandbox-opaque workers, absolute,
 *            protocol-relative and relative addresses - its
 *            performance entries name the site's own addresses
 *            and none of the inject machinery, a worker error's
 *            filename is the site's own address, and
 *            IdleDetector stands in no worker scope
 *   NEW-T63  every CSS declaration read back answers the real
 *            address: computed and inline camelCase,
 *            getPropertyValue, descriptors, and Typed OM get,
 *            getAll, iteration, parse and unparsed members,
 *            custom properties included; a value read back and
 *            handed in again loads through the proxy
 *   NEW-T64  an import map's integrity entry does not stand in
 *            the map the browser holds, in markup or inserted
 *            after load, and the mapped module still imports
 *   NEW-T65  a dynamic import of a data: / blob: specifier -
 *            literal, variable, and through an import map -
 *            runs rewritten, so its top is the tab's top
 *            document and the shell's storage stays out of
 *            reach, while an ordinary data: / blob: module
 *            (top-level await, a static import inside it, a
 *            json module, one module identity per specifier)
 *            still imports; document.referrer names the
 *            judged referrer of a same-frame navigation,
 *            truncated cross-origin and empty under
 *            noreferrer; a cross-origin pushState /
 *            replaceState throws SecurityError
 *   NEW-T108 CacheStorage.match does not recreate a cache
 *   NEW-T123 a 204 / 205 navigation settles its tab at once,
 *            the page standing, instead of loading to the
 *            shell's timeout
 *            deleted after its keys were listed
 *   NEW-T66  Cache API string, URL and Request keys name one
 *            entry under the real URL, a Request key's method
 *            and headers still judge the match, and addAll
 *            stores nothing when a fetch fails or the batch
 *            names a duplicate
 *   NEW-T95  session storage lives and dies with its tab: a
 *            duplicate and a window.open child start with a
 *            clone and then hold their own entries, closing a
 *            tab deletes its entries instead of leaving them
 *            for the pooled element's next tab, and reopening
 *            the closed tab restores them
 *   NEW-T98  a script-made xml-stylesheet instruction - made,
 *            mutated by data / nodeValue / textContent /
 *            appendData and its kin, cloned - loads through
 *            the proxy, an XSLT form standing without its
 *            href; a caption / col / colgroup background, an
 *            SVG image src and the color-profile /
 *            enable-background presentation attributes stand
 *            proxied raw and read back real. No case reaches
 *            the fixture origin directly
 *   NEW-T99  a cookie Domain naming another site (or a
 *            parent of an IP host) plants nothing there,
 *            while an upper-case or trailing-dot Domain
 *            naming the own host reads back as the same
 *            cookie; a data: document's about:blank child
 *            inherits the data: document's own storage
 *            namespace, never the embedder's, two data:
 *            documents share no namespace, and a data:
 *            document reads and sets no cookie; a missing
 *            name argument stands missing (TypeError) for
 *            IndexedDB, Cache Storage, BroadcastChannel,
 *            Web Locks and the storage methods instead of
 *            naming an "undefined" entry; a same-site
 *            clear() reaches the other tab key by key with
 *            the sender's real address as the event url,
 *            and the shell origin's own clear reaches no
 *            proxied document
 *   NEW-T122 a declarative shadow root the parser attaches -
 *            in a srcdoc child and in a document.write child -
 *            stands with its image's raw attribute naming no
 *            real address (the srcdoc image loads through
 *            the proxy; the about:blank one settles under
 *            that document's element-load limitation), and
 *            no case reaches the fixture origin directly
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  frameOf,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import { browserEngineName } from '../support/browser.mjs';
import {
  assertNoDirect,
  atUrl,
  rawAttrEntries,
  watchDirect,
} from '../support/proxy-behaviour.mjs';

describe('proxied-page behaviour', () => {
  it('NEW-T62: worker FontFace, performance entries, error filename and IdleDetector', async () => {
    await withShellTest(
      { loadPath: '/', allowPageErrors: ['boom-t62'] },
      async (page, { fixtureBase, appBase }) => {
        await withFailureArtifacts('NEW-T62', page, async () => {
          const originB = fixtureBase.replace('127.0.0.1', 'localhost');
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async ({ fixture, other }) => {
            const res = { pageIdle: typeof window.IdleDetector };
            const runWorker = (code, opts) => new Promise((resolve) => {
              const blob = new Blob([code],
                { type: 'text/javascript' });
              const worker = new Worker(
                URL.createObjectURL(blob), opts);
              const timer = setTimeout(
                () => resolve({ timeout: true }), 10000);
              worker.onmessage = (event) => {
                clearTimeout(timer);
                resolve(event.data);
              };
              worker.onerror = (event) => {
                res.lastWorkerError = {
                  filename: event.filename,
                  message: event.message,
                };
              };
            });
            const fontWorker = (src) => `
              (async () => {
                const out = { idle: typeof self.IdleDetector };
                try {
                  const face = new FontFace('wf', ${JSON.stringify(src)});
                  await face.load();
                  out.status = face.status;
                } catch (err) { out.status = 'err:' + err.name; }
                out.entries = performance.getEntries()
                  .map((entry) => entry.name);
                out.byType = performance
                  .getEntriesByType('resource')
                  .map((entry) => entry.name);
                postMessage(out);
              })();`;
            res.absCross = await runWorker(
              fontWorker('url(' + other + '/probe-font.woff2)'));
            res.protoRel = await runWorker(fontWorker(
              'url(//' + new URL(other).host + '/probe-font.woff2)'));
            res.relBlob = await runWorker(
              fontWorker('url(/probe-font.woff2)'));
            res.moduleWorker = await runWorker(`
              try {
                const face = new FontFace('wfm',
                  'url(${fixture}/probe-font.woff2)');
                await face.load();
                postMessage({ status: face.status,
                  idle: typeof self.IdleDetector });
              } catch (err) {
                postMessage({ status: 'err:' + err.name });
              }`, { type: 'module' });
            res.sharedWorker = await new Promise((resolve) => {
              const blob = new Blob([`
                onconnect = (event) => {
                  const port = event.ports[0];
                  (async () => {
                    const out = { idle: typeof self.IdleDetector };
                    try {
                      const face = new FontFace('ws',
                        'url(${fixture}/probe-font.woff2)');
                      await face.load();
                      out.status = face.status;
                    } catch (err) {
                      out.status = 'err:' + err.name;
                    }
                    out.entries = performance.getEntries()
                      .map((entry) => entry.name);
                    port.postMessage(out);
                  })();
                };`], { type: 'text/javascript' });
              const shared = new SharedWorker(
                URL.createObjectURL(blob));
              const timer = setTimeout(
                () => resolve({ timeout: true }), 10000);
              shared.port.onmessage = (event) => {
                clearTimeout(timer);
                resolve(event.data);
              };
              shared.port.start();
            });
            res.scriptWorker = await new Promise((resolve) => {
              const worker = new Worker('/font-worker.js');
              const timer = setTimeout(
                () => resolve({ timeout: true }), 10000);
              worker.onmessage = (event) => {
                clearTimeout(timer);
                resolve(event.data);
              };
              worker.onerror = (event) => {
                res.scriptWorkerError = event.filename;
              };
            });
            // Error filenames: a blob worker's and a script
            // worker's.
            res.blobError = await new Promise((resolve) => {
              const blob = new Blob(
                ['throw new Error("boom-t62");'],
                { type: 'text/javascript' });
              const worker = new Worker(URL.createObjectURL(blob));
              worker.onerror = (event) => resolve(event.filename);
              setTimeout(() => resolve('timeout'), 10000);
            });
            res.scriptError = await new Promise((resolve) => {
              const worker = new Worker('/throw-worker.js');
              worker.onerror = (event) => resolve(event.filename);
              setTimeout(() => resolve('timeout'), 10000);
            });
            // A sandbox-opaque frame's worker loads the font
            // through the proxy and reports to this document.
            res.sandboxFont = await new Promise((resolve) => {
              const timer = setTimeout(
                () => resolve('timeout'), 10000);
              const onMessage = (event) => {
                if (event.data &&
                    typeof event.data.sandboxFont === 'string') {
                  clearTimeout(timer);
                  removeEventListener('message', onMessage);
                  resolve(event.data.sandboxFont);
                }
              };
              addEventListener('message', onMessage);
              const embed = document.createElement('iframe');
              embed.setAttribute('sandbox', 'allow-scripts');
              embed.src = fixture + '/sandbox-font-frame';
              document.body.append(embed);
            });
            return res;
          }, { fixture: fixtureBase, other: originB });
          await new Promise((resolve) => setTimeout(resolve, 500));

          assert.deepEqual(direct, [],
            'no direct request to the fixture origin');
          assert.equal(out.pageIdle, 'undefined');
          // A worker font load completes through the proxy in
          // Chromium. In Firefox it does not complete and no
          // request stands for it; the absence of a direct
          // request above is the judgement there.
          const fontLoaded = (status, label) => {
            if (browserEngineName() === 'chromium') {
              assert.equal(status, 'loaded', label);
            } else {
              assert.ok(status === 'loaded' ||
                status === 'err:NetworkError',
                label + ': ' + status);
            }
          };
          fontLoaded(out.absCross.status,
            'cross-site font loads through the proxy');
          fontLoaded(out.protoRel.status,
            'protocol-relative font loads through the proxy');
          // A root-relative address in a blob worker resolves
          // against the blob address's origin, as in a browser,
          // and loads through the proxy.
          fontLoaded(out.relBlob.status,
            'root-relative font in a blob worker loads');
          // A module worker does not start through the proxy in
          // Firefox; no direct request stands for it above.
          if (browserEngineName() === 'chromium') {
            fontLoaded(out.moduleWorker.status, 'module worker font');
          }
          fontLoaded(out.sharedWorker.status, 'shared worker font');
          fontLoaded(out.scriptWorker.rootRel,
            'root-relative font in a script worker loads');
          fontLoaded(out.scriptWorker.plainRel,
            'relative font in a script worker loads');
          fontLoaded(out.sandboxFont,
            'sandbox-opaque worker font loads through the proxy');
          const idleWorkers = [out.absCross, out.protoRel,
            out.sharedWorker, out.scriptWorker];
          if (browserEngineName() === 'chromium') {
            idleWorkers.push(out.moduleWorker);
          }
          for (const worker of idleWorkers) {
            assert.equal(worker.idle, 'undefined',
              'IdleDetector stands in no worker scope');
          }
          const entrySets = [
            out.absCross.entries, out.absCross.byType,
            out.sharedWorker.entries, out.scriptWorker.entries,
          ];
          for (const entries of entrySets) {
            assert.ok(Array.isArray(entries), 'entries reported');
            for (const name of entries) {
              assert.ok(!name.includes('/sj/'),
                'no proxied address in an entry name: ' + name);
              assert.ok(!name.includes('scramjet'),
                'no inject script in an entry name: ' + name);
              assert.ok(!name.startsWith('data:'),
                'no inject data script in an entry name: ' + name);
              assert.ok(!name.startsWith(appBase),
                'no app-origin entry name: ' + name);
            }
          }
          if (browserEngineName() === 'chromium') {
            assert.ok(out.absCross.entries.includes(
              originB + '/probe-font.woff2'),
              'the font entry names the real address: ' +
                JSON.stringify(out.absCross.entries));
          }
          assert.ok(out.blobError.startsWith(
            'blob:' + fixtureBase + '/'),
            'blob worker error filename is the real blob address: ' +
              out.blobError);
          assert.equal(out.scriptError,
            fixtureBase + '/throw-worker.js',
            'script worker error filename is the real address');
        });
      });
  });

  it('NEW-T63: CSS declaration and Typed OM readback answers the real address', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T63', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const el = document.createElement('div');
          el.style.cssText =
            'background-image: url(' + fixture + '/c-bg.png);' +
            'backdrop-filter: url(' + fixture + '/c-bd.svg);' +
            '-webkit-box-reflect: below 0 url(' + fixture +
              '/c-ref.png);' +
            '-webkit-mask-box-image-source: url(' + fixture +
              '/c-mbi.png);' +
            'mask-image: url(' + fixture + '/c-mask.png);' +
            '--x: url(' + fixture + '/c-var.png);';
          document.body.append(el);
          const cs = getComputedStyle(el);
          res.computed = {
            backgroundImage: cs.backgroundImage,
            backdropFilter: cs.backdropFilter,
            webkitBoxReflect: cs.webkitBoxReflect,
            webkitMaskBoxImageSource: cs.webkitMaskBoxImageSource,
            maskImage: cs.maskImage,
            gpvBackdrop: cs.getPropertyValue('backdrop-filter'),
            gpvCustom: cs.getPropertyValue('--x'),
            descBackdrop: Object.getOwnPropertyDescriptor(
              cs, 'backdropFilter')?.value,
            instanceofDecl: cs instanceof CSSStyleDeclaration,
          };
          res.inline = {
            backdropFilter: el.style.backdropFilter,
            webkitBoxReflect: el.style.webkitBoxReflect,
            descBackdrop: Object.getOwnPropertyDescriptor(
              el.style, 'backdropFilter')?.value,
            cssText: el.style.cssText,
          };
          try {
            cs.color = 'rgb(1, 2, 3)';
            res.computedAssign = 'assigned:' + cs.color;
          } catch (err) {
            res.computedAssign = 'err:' + err.name;
          }
          res.typedAvailable =
            typeof el.computedStyleMap === 'function' &&
            typeof el.attributeStyleMap === 'object';
          if (res.typedAvailable) {
            const map = el.computedStyleMap();
            const bg = map.get('background-image');
            res.typed = {
              bg: String(bg),
              bgIsImage: typeof CSSImageValue === 'function' &&
                bg instanceof CSSImageValue,
              bgAll: map.getAll('background-image').map(String),
              backdrop: String(map.get('backdrop-filter')),
              custom: String(map.get('--x')),
              customMembers: [...map.get('--x')],
              entries: [...map]
                .filter(([name]) => name === 'background-image' ||
                  name === '--x')
                .map(([name, values]) =>
                  name + '=' + values.map(String).join(',')),
              valuesHasBg: [...map.values()]
                .some((values) => values.map(String)
                  .join(',').includes('/c-bg.png')),
            };
            let forEachBg = null;
            map.forEach((values, name) => {
              if (name === 'background-image') {
                forEachBg = values.map(String);
              }
            });
            res.typed.forEachBg = forEachBg;
            const amap = el.attributeStyleMap;
            res.typed.attrBg = String(amap.get('background-image'));
            res.typed.attrBackdrop =
              String(amap.get('backdrop-filter'));
            res.typed.attrCustom = String(amap.get('--x'));
            res.typed.parse = String(CSSStyleValue.parse(
              'background-image', 'url(' + fixture + '/c-parse.png)'));
            res.typed.parseAll = CSSStyleValue.parseAll(
              'background-image', 'url(' + fixture + '/c-parse.png)')
              .map(String);
            const unparsed = new CSSUnparsedValue(
              ['url(' + fixture + '/c-unparsed.png)']);
            res.typed.unparsedMembers = [...unparsed];
            res.typed.unparsedLength = unparsed.length;
            res.typed.unparsedString = String(unparsed);
            // A value read back, handed in again: into a map, a
            // keyframe and an animation. None may load directly.
            const el2 = document.createElement('div');
            document.body.append(el2);
            el2.attributeStyleMap.set('background-image', bg);
            res.writeBack = {
              inline: el2.style.backgroundImage,
              computed: getComputedStyle(el2).backgroundImage,
            };
            const effect = new KeyframeEffect(el2, [
              { backgroundImage: bg }, { backgroundImage: bg },
            ], { duration: 1000 });
            const animation = new Animation(effect);
            animation.play();
            await new Promise((resolve) => setTimeout(resolve, 300));
            animation.cancel();
            res.writeBack.animated = 'ok';
          }
          return res;
        }, fixtureBase);
        await new Promise((resolve) => setTimeout(resolve, 500));

        assert.deepEqual(direct, [],
          'no direct request to the fixture origin');
        const real = (value, path) => {
          // An unparsed value serialises with CSS escapes; judge
          // the address with the escapes read as the characters
          // they name, as a browser parses them.
          const plain = typeof value === 'string'
            ? value.replace(/\\(.)/g, '$1') : value;
          assert.ok(typeof plain === 'string' &&
            plain.includes(fixtureBase + path),
            'readback names the real address ' + path + ': ' + value);
          assert.ok(!plain.includes('/sj/'),
            'readback names no proxied address: ' + value);
        };
        real(out.computed.backgroundImage, '/c-bg.png');
        real(out.computed.backdropFilter, '/c-bd.svg');
        real(out.computed.gpvBackdrop, '/c-bd.svg');
        // A declaration's own data properties are Chromium's
        // shape; where no descriptor stands, the plain read
        // above is the read back.
        if (typeof out.computed.descBackdrop === 'string') {
          real(out.computed.descBackdrop, '/c-bd.svg');
        }
        real(out.computed.maskImage, '/c-mask.png');
        real(out.computed.gpvCustom, '/c-var.png');
        if (out.computed.webkitBoxReflect &&
            out.computed.webkitBoxReflect !== 'none') {
          real(out.computed.webkitBoxReflect, '/c-ref.png');
        }
        if (out.computed.webkitMaskBoxImageSource &&
            out.computed.webkitMaskBoxImageSource !== 'none') {
          real(out.computed.webkitMaskBoxImageSource, '/c-mbi.png');
        }
        assert.equal(out.computed.instanceofDecl, true);
        real(out.inline.backdropFilter, '/c-bd.svg');
        if (typeof out.inline.descBackdrop === 'string') {
          real(out.inline.descBackdrop, '/c-bd.svg');
        }
        assert.ok(!out.inline.cssText.includes('/sj/'),
          'inline cssText names no proxied address');
        assert.ok(out.computedAssign.startsWith('err:') ||
          !out.computedAssign.includes('rgb(1, 2, 3)'),
          'a computed assignment does not take: ' +
            out.computedAssign);
        if (out.typedAvailable) {
          real(out.typed.bg, '/c-bg.png');
          assert.equal(out.typed.bgIsImage, true,
            'the read-back value keeps its type');
          real(out.typed.bgAll[0], '/c-bg.png');
          real(out.typed.backdrop, '/c-bd.svg');
          real(out.typed.custom, '/c-var.png');
          real(out.typed.customMembers.join(''), '/c-var.png');
          for (const entry of out.typed.entries) {
            assert.ok(!entry.includes('/sj/'),
              'iteration names no proxied address: ' + entry);
          }
          assert.equal(out.typed.valuesHasBg, true);
          real(out.typed.forEachBg[0], '/c-bg.png');
          real(out.typed.attrBg, '/c-bg.png');
          real(out.typed.attrBackdrop, '/c-bd.svg');
          real(out.typed.attrCustom, '/c-var.png');
          real(out.typed.parse, '/c-parse.png');
          real(out.typed.parseAll[0], '/c-parse.png');
          real(out.typed.unparsedMembers.join(''), '/c-unparsed.png');
          assert.equal(out.typed.unparsedLength,
            out.typed.unparsedMembers.length);
          real(out.typed.unparsedString, '/c-unparsed.png');
          real(out.writeBack.inline, '/c-bg.png');
          real(out.writeBack.computed, '/c-bg.png');
          assert.equal(out.writeBack.animated, 'ok');
        }
      });
    });
  });

  it('NEW-T64: import map integrity does not stand in the held map', async () => {
    await withShellTest(
      { loadPath: '/importmap-integrity-probe' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T64', page, async () => {
          const frame = await activeFrame(page);
          const staticImport = await frame.evaluate(
            () => window.__imIntegrity);
          assert.equal(staticImport, 'ok:module-ok',
            'the mapped module imports with a wrong integrity hash');
          // The same JSON inserted after load.
          const dynamic = await frame.evaluate(async (fixture) => {
            const script = document.createElement('script');
            script.type = 'importmap';
            script.id = 'dyn-importmap';
            script.textContent = JSON.stringify({
              imports: { 'dyn-mod': fixture + '/probe-module.js' },
              integrity: {
                [fixture + '/probe-module.js']:
                  'sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
                  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
              },
            });
            document.head.append(script);
            try {
              const mod = await window.__imDynImport();
              return 'ok:' + mod.value;
            } catch (err) {
              return 'err:' + err.name;
            }
          }, fixtureBase);
          // A browser without dynamic import maps refuses the
          // second map itself; the held-map judgement below is
          // the integrity one either way.
          assert.ok(dynamic === 'ok:module-ok' ||
            dynamic.startsWith('err:'),
            'dynamic import outcome: ' + dynamic);
          // The map as the browser holds it, read through CDP
          // (Chromium only): no integrity entry and no hash
          // stands in it, and the mapped address stands in
          // codec form.
          if (browserEngineName() === 'chromium') {
            const cdp = await context.newCDPSession(page);
            await cdp.send('DOM.enable');
            const { root } = await cdp.send('DOM.getDocument',
              { depth: -1, pierce: true });
            await cdp.detach();
            const maps = [];
            const walk = (node) => {
              const attrs = node.attributes || [];
              const typeAt = attrs.indexOf('type');
              if (node.nodeName === 'SCRIPT' && typeAt >= 0 &&
                  attrs[typeAt + 1] === 'importmap') {
                maps.push((node.children || [])
                  .map((child) => child.nodeValue || '').join(''));
              }
              for (const child of node.children || []) walk(child);
              if (node.contentDocument) walk(node.contentDocument);
              for (const shadow of node.shadowRoots || []) {
                walk(shadow);
              }
            };
            walk(root);
            assert.ok(maps.length >= 2,
              'both import maps stand in the document: ' +
                JSON.stringify(maps));
            for (const map of maps) {
              assert.ok(!map.includes('integrity'),
                'no integrity entry in the held map: ' + map);
              assert.ok(!map.includes('sha384-'),
                'no integrity hash in the held map: ' + map);
              assert.ok(map.includes('~.'),
                'the mapped address stands in codec form: ' + map);
            }
          }
        });
      });
  });
  it('NEW-T65: dynamic data/blob imports run rewritten, referrer and history judge as a browser', async () => {
    await withShellTest(
      { loadPath: '/importmap-integrity-probe' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T65', page, async () => {
          const originB = fixtureBase.replace('127.0.0.1', 'localhost');
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async ({ fixture, other }) => {
            const res = { initialReferrer: document.referrer };
            const probeCode =
              'export const topTitle = top.document.title;' +
              'export const shellSettings = (() => { try {' +
              'return top.localStorage.getItem("yoroxy:settings");' +
              '} catch (err) { return "err:" + err.name; } })();' +
              'export const metaUrl = import.meta.url;' +
              'export const value = 42;';
            const dataSpec = 'data:text/javascript,' +
              encodeURIComponent(probeCode);
            const map = document.createElement('script');
            map.type = 'importmap';
            map.textContent = JSON.stringify({
              imports: { 'inline-mod': dataSpec },
            });
            document.head.append(map);
            const importer = document.createElement('script');
            importer.type = 'module';
            importer.textContent =
              'window.__dynImport = (spec, opts) => imp' +
              'ort(spec, opts);' +
              'window.__literalData = () => imp' + 'ort(' +
              JSON.stringify(dataSpec) + ');';
            document.head.append(importer);
            for (let i = 0; i < 100 && !window.__dynImport; i++) {
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            const read = (mod) => ({
              topTitle: mod.topTitle,
              shellSettings: mod.shellSettings,
              metaUrl: mod.metaUrl,
              value: mod.value,
            });
            const attempt = async (fn) => {
              try { return read(await fn()); }
              catch (err) { return { err: err.name + ': ' + err.message }; }
            };
            res.literalData = await attempt(() => window.__literalData());
            res.variableData = await attempt(
              () => window.__dynImport(dataSpec));
            res.importMapData = await attempt(
              () => window.__dynImport('inline-mod'));
            const blobSpec = URL.createObjectURL(new Blob(
              [probeCode], { type: 'text/javascript' }));
            res.blob = await attempt(() => window.__dynImport(blobSpec));
            res.blobSpec = blobSpec;
            const again1 = await window.__dynImport(dataSpec);
            const again2 = await window.__dynImport(dataSpec);
            res.sameModule = again1 === again2;
            const tlaSpec = 'data:text/javascript,' + encodeURIComponent(
              'export const value = await Promise.resolve(7);' +
              'export const topTitle = top.document.title;');
            res.topLevelAwait = await attempt(
              () => window.__dynImport(tlaSpec));
            const nestedSpec = URL.createObjectURL(new Blob([
              'imp' + 'ort { value } fr' + 'om ' +
              JSON.stringify(fixture + '/probe-module.js') + ';' +
              'export { value };' +
              'export const topTitle = top.document.title;',
            ], { type: 'text/javascript' }));
            res.nestedStatic = await attempt(
              () => window.__dynImport(nestedSpec));
            const bareSpec = 'data:text/javascript,' + encodeURIComponent(
              'imp' + 'ort { value } fr' +
              'om "probe-mod"; export { value };' +
              'export const topTitle = top.document.title;');
            res.nestedBare = await attempt(
              () => window.__dynImport(bareSpec));
            const relativeSpec = 'data:text/javascript,' +
              encodeURIComponent(
                'imp' + 'ort { value } fr' +
                'om "./probe-module.js";' +
                'export { value };');
            res.nestedRelative = await attempt(
              () => window.__dynImport(relativeSpec));
            res.json = await window.__dynImport(
              'data:application/json,{"value":3}',
              { with: { type: 'json' } })
              .then((mod) => mod.default.value)
              .catch((err) => 'err:' + err.name);
            res.plainMime = await attempt(() => window.__dynImport(
              'data:text/plain,export const value = 1;'));
            res.crossBlob = await attempt(() => window.__dynImport(
              'blob:' + other + '/00000000-0000-0000-0000-000000000000'));
            res.workerData = await new Promise((resolve) => {
              const worker = new Worker(URL.createObjectURL(new Blob([
                'const mod = await imp' + 'ort(' +
                JSON.stringify('data:text/javascript,' +
                  encodeURIComponent('export const value = 5;')) +
                '); postMessage(mod.value);',
              ], { type: 'text/javascript' })), { type: 'module' });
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
            const historyAttempt = (fn) => {
              try { fn(); return 'ok'; }
              catch (err) { return err.name; }
            };
            const before = location.href;
            res.pushCross = historyAttempt(() =>
              history.pushState(null, '', other + '/elsewhere'));
            res.pushProtocolRelative = historyAttempt(() =>
              history.pushState(null, '',
                '//' + new URL(other).host + '/elsewhere'));
            res.replaceCross = historyAttempt(() =>
              history.replaceState(null, '', other + '/elsewhere'));
            res.historyUnchanged = location.href === before;
            res.pushSame = historyAttempt(() =>
              history.pushState(null, '', '/pushed-by-t65'));
            res.pushedPath = new URL(document.URL).pathname;
            history.replaceState(null, '',
              '/importmap-integrity-probe');
            return res;
          }, { fixture: fixtureBase, other: originB });
          assert.equal(out.initialReferrer, '',
            'an address-bar load names no referrer');
          for (const key of ['literalData', 'variableData',
            'importMapData', 'blob']) {
            assert.equal(out[key].value, 42, key + ' imports: ' +
              JSON.stringify(out[key]));
            assert.notEqual(out[key].topTitle, 'Yoroxy',
              key + ' top is not the shell: ' + out[key].topTitle);
            assert.equal(out[key].topTitle,
              'Importmap Integrity Probe',
              key + ' top is the tab top document');
            assert.equal(out[key].shellSettings, null,
              key + ' cannot read the shell settings');
          }
          assert.ok(out.literalData.metaUrl.startsWith('data:'),
            'import.meta.url names the data specifier: ' +
            out.literalData.metaUrl);
          assert.equal(out.blob.metaUrl, out.blobSpec,
            'import.meta.url names the blob specifier');
          assert.equal(out.sameModule, true,
            'one specifier keeps one module identity');
          assert.equal(out.topLevelAwait.value, 7,
            'top-level await runs: ' +
            JSON.stringify(out.topLevelAwait));
          assert.equal(out.nestedStatic.value, 'module-ok',
            'a static import inside a blob module loads proxied: ' +
            JSON.stringify(out.nestedStatic));
          assert.equal(out.nestedBare.value, 'module-ok',
            'a bare import inside a data module uses the map: ' +
            JSON.stringify(out.nestedBare));
          assert.ok(out.nestedRelative.err,
            'a relative import inside a data module is refused: ' +
            JSON.stringify(out.nestedRelative));
          assert.equal(out.json, 3, 'a json data module imports');
          assert.ok(out.plainMime.err,
            'a non-JavaScript MIME type is refused');
          assert.ok(out.crossBlob.err,
            'a blob naming another origin is refused');
          assert.equal(out.workerData, 5,
            'a module worker imports a data module');
          assert.equal(out.pushCross, 'SecurityError',
            'cross-origin pushState throws');
          assert.equal(out.pushProtocolRelative, 'SecurityError',
            'protocol-relative cross-origin pushState throws');
          assert.equal(out.replaceCross, 'SecurityError',
            'cross-origin replaceState throws');
          assert.equal(out.historyUnchanged, true,
            'a refused pushState leaves the address standing');
          assert.equal(out.pushSame, 'ok', 'same-origin pushState');
          assert.equal(out.pushedPath, '/pushed-by-t65');
          // Same-frame navigations: the referrer is the page
          // navigated from, truncated cross-origin, and empty
          // under rel=noreferrer.
          const navigate = async (href, rel) => {
            const current = await activeFrame(page);
            await current.evaluate(({ href, rel }) => {
              const link = document.createElement('a');
              link.href = href;
              if (rel) link.rel = rel;
              document.body.append(link);
              link.click();
            }, { href, rel });
            for (let i = 0; i < 100; i++) {
              const next = await activeFrame(page);
              const state = await next.evaluate(() => ({
                path: new URL(document.URL).pathname,
                referrer: document.referrer,
              })).catch(() => null);
              if (state && state.path ===
                  href.replace(/^https?:\/\/[^/]+/, '')) return state;
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            throw new Error('navigation to ' + href + ' did not land');
          };
          const same = await navigate('/p2');
          assert.equal(same.referrer,
            fixtureBase + '/importmap-integrity-probe',
            'a same-origin same-frame navigation names its referrer');
          const cross = await navigate(originB + '/p3');
          assert.equal(cross.referrer, fixtureBase + '/',
            'a cross-origin navigation truncates to the origin');
          const suppressed = await navigate(fixtureBase + '/', 'noreferrer');
          assert.equal(suppressed.referrer, '',
            'rel=noreferrer names no referrer');
        });
      });
  });

  it('NEW-T66: Cache key forms name one entry and addAll is atomic', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T66', page, async () => {
        const frame = await activeFrame(page);
        // The fixture origin is named outright: code injected
        // by evaluate reads the native location, not the real
        // address a page script reads.
        const out = await frame.evaluate(async (fixture) => {
          const text = async (hit) => hit ? await hit.text() : null;
          const res = {};
          await caches.delete('t66');
          await caches.delete('t66-batch');
          const cache = await caches.open('t66');
          // A string key, read back in the other two forms: one
          // entry under the real URL, not one per form.
          await cache.put('/t66-a', new Response('A'));
          res.byRequest = await text(
            await cache.match(new Request('/t66-a')));
          res.byUrl = await text(
            await cache.match(new URL('/t66-a', fixture + '/')));
          // A Request key keeps the headers cache matching
          // judges: the stored Vary answer meets only a query
          // carrying the same header.
          await cache.put(
            new Request('/t66-b', { headers: { 'x-t66': '1' } }),
            new Response('B', { headers: { vary: 'x-t66' } }));
          res.varyString = await text(await cache.match('/t66-b'));
          res.varySame = await text(await cache.match(
            new Request('/t66-b', { headers: { 'x-t66': '1' } })));
          res.varyOther = await text(await cache.match(
            new Request('/t66-b', { headers: { 'x-t66': '2' } })));
          res.viaStorage = await text(await caches.match(
            new Request('/t66-b', { headers: { 'x-t66': '1' } })));
          res.keys = (await cache.keys()).map((r) => r.url).sort();
          res.origin = fixture;
          // Deleting in Request form removes the string entry.
          res.deleted = await cache.delete(new Request('/t66-a'));
          res.afterDelete = await text(await cache.match('/t66-a'));

          // addAll stores nothing when one fetch fails, and
          // nothing when the batch names one address twice.
          const batch = await caches.open('t66-batch');
          res.addAllFailed = await batch.addAll(
            ['/probe.css?t66=1', '/no-such-t66-entry']).then(
            () => 'stored', (err) => 'error:' + err.name);
          res.afterFailure = (await batch.keys()).length;
          res.addAllDuplicate = await batch.addAll(
            ['/probe.css?t66=2', '/probe.css?t66=2']).then(
            () => 'stored', (err) => 'error:' + err.name);
          res.afterDuplicate = (await batch.keys()).length;
          await batch.addAll(
            ['/probe.css?t66=3', new Request('/probe.css?t66=4')]);
          res.afterBatch = (await batch.keys())
            .map((r) => r.url).sort();
          // A non-GET add is refused, as a browser refuses it,
          // and stores nothing.
          res.addPost = await batch.add(
            new Request('/probe.css?t66=5', { method: 'POST' })).then(
            () => 'stored', (err) => 'error:' + err.name);
          res.afterPost = (await batch.keys()).length;
          await caches.delete('t66');
          await caches.delete('t66-batch');
          return res;
        }, fixtureBase);
        assert.equal(out.byRequest, 'A',
          'a Request match reads the string entry');
        assert.equal(out.byUrl, 'A', 'a URL match reads the string entry');
        assert.equal(out.varyString, null,
          'a string query carries no Vary header to match');
        assert.equal(out.varySame, 'B',
          'a Request match with the stored header reads the entry');
        assert.equal(out.varyOther, null,
          'a Request match with another header does not');
        assert.equal(out.viaStorage, 'B',
          'CacheStorage.match reads the Request entry');
        assert.deepEqual(out.keys,
          [out.origin + '/t66-a', out.origin + '/t66-b'],
          'keys name the real URLs, one entry per address');
        assert.equal(out.deleted, true,
          'a Request delete removes the string entry');
        assert.equal(out.afterDelete, null, 'the entry is gone');
        assert.equal(out.addAllFailed, 'error:TypeError',
          'addAll refuses when a fetch fails');
        assert.equal(out.afterFailure, 0,
          'a failed addAll stored nothing, first entry included');
        assert.equal(out.addAllDuplicate, 'error:InvalidStateError',
          'addAll refuses a duplicate address');
        assert.equal(out.afterDuplicate, 0,
          'a duplicate addAll stored nothing');
        assert.deepEqual(out.afterBatch,
          [out.origin + '/probe.css?t66=3',
            out.origin + '/probe.css?t66=4'],
          'a sound addAll stores every entry under its real URL');
        assert.equal(out.addPost, 'error:TypeError',
          'a non-GET add is refused');
        assert.equal(out.afterPost, 2, 'the refused add stored nothing');
      });
    });
  });

  it('NEW-T108: CacheStorage.match does not recreate a deleted cache', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('NEW-T108', page, async () => {
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          await caches.delete('t108');
          const cache = await caches.open('t108');
          await cache.put('/t108-a', new Response('A'));
          await caches.delete('t108');
          // The keys snapshot a match starts from, standing
          // after a concurrent delete removed the cache it
          // names: the match must not open it back into being.
          caches.keys = async () => ['t108'];
          let hit;
          try {
            hit = await caches.match('/t108-a');
          } finally {
            delete caches.keys;
          }
          const result = {
            hit: !!hit,
            has: await caches.has('t108'),
            keys: await caches.keys(),
          };
          await caches.delete('t108');
          // Two caches holding one address: the storage match
          // reads the first-created cache's entry, a named
          // cache reads that cache's, and ignoreSearch stands.
          const first = await caches.open('t108-first');
          await first.put('/t108-x?q=1', new Response('first'));
          const second = await caches.open('t108-second');
          await second.put('/t108-x?q=1', new Response('second'));
          result.firstMatch = await (await caches.match('/t108-x?q=1')).text();
          result.namedMatch = await (await caches.match('/t108-x?q=1',
            { cacheName: 't108-second' })).text();
          result.ignoreSearch = await (await caches.match('/t108-x?q=2',
            { ignoreSearch: true })).text();
          result.missingNamed = !!(await caches.match('/t108-x?q=1',
            { cacheName: 't108-absent' }));
          result.absentCreated = await caches.has('t108-absent');
          await caches.delete('t108-first');
          await caches.delete('t108-second');
          return result;
        });
        assert.equal(out.hit, false, 'the deleted entry does not match');
        assert.equal(out.has, false,
          'the match did not recreate the cache');
        assert.ok(!out.keys.includes('t108'),
          'the cache stays deleted: ' + out.keys);
        assert.equal(out.firstMatch, 'first',
          'the storage match reads the first-created cache');
        assert.equal(out.namedMatch, 'second',
          'a named cache reads that cache');
        assert.equal(out.ignoreSearch, 'first',
          'ignoreSearch stands through the storage match');
        assert.equal(out.missingNamed, false,
          'an absent named cache matches nothing');
        assert.equal(out.absentCreated, false,
          'and is not created by the match');
      });
    });
  });

  it('NEW-T123: a 204 / 205 navigation settles its tab, the page standing', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T123', page, async () => {
          for (const path of ['/no-content', '/reset-content']) {
            await typeAddress(page, fixtureBase + path);
            // The settle is the download settle's one-second
            // wait, not the 45-second loading timeout: the
            // tab leaves loading well inside this bound, and
            // the page it stood on is still there.
            await page.waitForFunction(
              () => window.Yoroxy.shell.tabs.getActive()
                .loadState !== 'loading',
              null, { timeout: 10000, polling: 100 });
            const frame = await activeFrame(page);
            assert.ok(await frame.textContent('body'),
              path + ': the standing page remains');
            await typeAddress(page, fixtureBase + '/');
            await page.waitForFunction(
              () => window.Yoroxy.shell.tabs.getActive()
                .loadState === 'loaded',
              null, { timeout: 20000, polling: 100 });
          }
        });
      });
  });

  it('NEW-T95: session storage is cloned for a duplicate and a window.open child, deleted on close, restored on reopen', async () => {
    await withShellTest(
      { loadPath: '/sandbox-inner' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T95', page, async () => {
          const sessionOf = async (frame) =>
            frame.evaluate(() => sessionStorage.getItem('s1'));
          const waitLoaded = () => page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getActive().loadState ===
              'loaded',
            null, { timeout: 20000, polling: 100 });
          const frame = await activeFrame(page);
          await frame.evaluate(() =>
            sessionStorage.setItem('s1', 'orig'));
          const origId = (await tabsInfo(page))[0].id;

          // A duplicate starts with a clone, then holds its own
          // entries: writing in it, and closing it, leaves the
          // source's session standing.
          await page.evaluate((id) =>
            window.Yoroxy.shell.tabs.duplicate(id), origId);
          await waitForTabCount(page, 2);
          await waitLoaded();
          const dup = await activeFrame(page);
          assert.equal(await sessionOf(dup), 'orig',
            'a duplicate starts with the source session');
          await dup.evaluate(() => sessionStorage.setItem('s1', 'dup'));
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.close(tabs.getActive().id);
          });
          await waitForTabCount(page, 1);
          assert.equal(await sessionOf(await frameOf(page, origId)),
            'orig', 'the source session stands after the duplicate');

          // A window.open child starts with a clone too.
          await (await frameOf(page, origId)).click('#open-blank');
          await waitForTabCount(page, 2);
          await waitLoaded();
          assert.equal(await sessionOf(await activeFrame(page)),
            'orig', 'a window.open child starts with the opener session');
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.close(tabs.getActive().id);
          });
          await waitForTabCount(page, 1);

          // Closing the tab itself deletes its entries; the
          // Undo reopen restores them. A keeper tab stands so
          // the close is an ordinary one, not the last tab's.
          await typeAddress(page, fixtureBase + '/p3', { alt: true });
          await waitForTabCount(page, 2);
          await waitLoaded();
          await page.evaluate((id) =>
            window.Yoroxy.shell.tabs.activate(id), origId);
          await page.locator('.tab .tab-close').first().click();
          await waitForTabCount(page, 1);
          await page.waitForSelector('#toasts .toast');
          await page.click('.toast-action');
          await waitForTabCount(page, 2);
          await waitLoaded();
          assert.equal(await sessionOf(await activeFrame(page)),
            'orig', 'a reopened tab restores its session');

          // Closing it again, with no reopen, leaves nothing
          // behind: a fresh tab on the site - reusing a pooled
          // element - reads no session, and no entry stands in
          // the shell's session storage under any frame prefix.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.close(tabs.getActive().id);
          });
          await waitForTabCount(page, 1);
          await typeAddress(page, fixtureBase + '/sandbox-inner',
            { alt: true });
          await waitForTabCount(page, 2);
          await waitLoaded();
          assert.equal(await sessionOf(await activeFrame(page)), null,
            'a fresh tab inherits no closed tab session');
          assert.deepEqual(
            await page.evaluate(() => Object.keys(sessionStorage)
              .filter((key) => key.endsWith('@s1'))),
            [], 'no session entry stands after the close');
        });
      });
  });
  it('NEW-T98: script-made stylesheet instructions and table/SVG load attributes stand proxied', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T98', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const wait = (ms) =>
              new Promise((r) => setTimeout(r, ms));
            const mkPi = (data) => document
              .createProcessingInstruction('xml-stylesheet', data);
            const made = [
              ['basic', 'type="text/css" href="' + fixture +
                '/probe.css?kw=t98-basic"'],
              ['noType', 'href="' + fixture +
                '/probe.css?kw=t98-notype"'],
              ['alternate', "type='text/css' alternate='yes' " +
                "href='" + fixture + "/probe.css?kw=t98-alt'"],
              ['relative',
                'type="text/css" href="/probe.css?kw=t98-rel"'],
              ['xsl', 'type="text/xsl" href="' + fixture +
                '/probe.xsl?kw=t98-xsl"'],
            ];
            for (const [name, data] of made) {
              const pi = mkPi(data);
              document.insertBefore(pi, document.documentElement);
              res[name] = pi.data;
              res[name + 'InDoc'] = pi.parentNode === document;
              await wait(200);
            }
            const mutated = [
              ['byData', (pi) => {
                pi.data = 'type="text/css" href="' + fixture +
                  '/probe.css?kw=t98-data"';
              }],
              ['byNodeValue', (pi) => {
                pi.nodeValue = 'type="text/css" href="' + fixture +
                  '/probe.css?kw=t98-nodevalue"';
              }],
              ['byTextContent', (pi) => {
                pi.textContent = 'type="text/css" href="' +
                  fixture + '/probe.css?kw=t98-textcontent"';
              }],
              ['byAppend', (pi) => {
                pi.appendData('href="' + fixture +
                  '/probe.css?kw=t98-append"');
              }],
              ['toXsl', (pi) => {
                pi.data = 'type="text/xsl" href="' + fixture +
                  '/probe.xsl?kw=t98-toxsl"';
              }],
            ];
            for (const [name, mutate] of mutated) {
              const pi = mkPi(name === 'byAppend'
                ? 'type="text/css" '
                : 'type="text/css" href="/probe.css?kw=t98-' +
                  name + '-rel"');
              document.insertBefore(pi, document.documentElement);
              mutate(pi);
              res[name] = pi.data;
              res[name + 'InDoc'] = pi.parentNode === document;
              await wait(200);
            }
            const clone = mkPi(
              'type="text/css" href="/probe.css?kw=t98-clone-rel"')
              .cloneNode();
            clone.data = 'type="text/css" href="' + fixture +
              '/probe.css?kw=t98-clone"';
            document.insertBefore(clone, document.documentElement);
            res.clone = clone.data;
            await wait(200);
            const host = document.createElement('div');
            host.innerHTML =
              '<table><caption id="t98-caption" background="' +
              fixture + '/icon.png?kw=t98-caption">c</caption>' +
              '<colgroup id="t98-colgroup" background="' +
              fixture + '/icon.png?kw=t98-colgroup">' +
              '<col id="t98-col" background="' + fixture +
              '/icon.png?kw=t98-col"></colgroup>' +
              '<tr><td>x</td></tr></table>' +
              '<svg width="10" height="10">' +
              '<image id="t98-img" src="' + fixture +
              '/icon.png?kw=t98-svg-image-src" width="10" ' +
              'height="10"></image>' +
              '<rect id="t98-rect" width="10" height="10" ' +
              'color-profile="url(' + fixture +
              '/icon.png?kw=t98-color-profile)" ' +
              'enable-background="new url(' + fixture +
              '/icon.png?kw=t98-enable-bg)"></rect></svg>';
            document.body.appendChild(host);
            for (const id of ['t98-caption', 't98-colgroup',
              't98-col']) {
              res[id] = document.getElementById(id)
                .getAttribute('background');
            }
            res.svgImageSrc = document.getElementById('t98-img')
              .getAttribute('src');
            res.colorProfile = document.getElementById('t98-rect')
              .getAttribute('color-profile');
            res.enableBackground =
              document.getElementById('t98-rect')
                .getAttribute('enable-background');
            const text = document.createTextNode('hello');
            document.body.appendChild(text);
            text.data = 'world ' + fixture + '/plain-text';
            res.textData = text.data;
            const comment = document.createComment(
              'note ' + fixture + '/comment');
            document.body.appendChild(comment);
            res.commentData = comment.data;
            const other = document.createProcessingInstruction(
              'my-pi', 'href="' + fixture + '/other"');
            document.insertBefore(other, document.documentElement);
            res.otherPiData = other.data;
            await wait(300);
            return res;
          }, fixtureBase);
          for (const name of ['basic', 'noType', 'alternate',
            'relative', 'byData', 'byNodeValue', 'byTextContent',
            'byAppend', 'clone']) {
            assert.ok(out[name].includes('/sj/') &&
              !out[name].includes(fixtureBase),
              name + ' instruction stands proxied: ' + out[name]);
          }
          for (const name of ['xsl', 'toXsl']) {
            assert.ok(!out[name].includes('href=') &&
              !out[name].includes(fixtureBase),
              name + ' instruction stands without its href: ' +
              out[name]);
            assert.equal(out[name + 'InDoc'], true,
              name + ' instruction stands in the document');
          }
          for (const id of ['t98-caption', 't98-colgroup',
            't98-col']) {
            assert.ok(out[id].startsWith(fixtureBase + '/icon.png'),
              id + ' background reads back real: ' + out[id]);
          }
          assert.ok(out.svgImageSrc.startsWith(
            fixtureBase + '/icon.png'),
            'SVG image src reads back real: ' + out.svgImageSrc);
          assert.ok(out.colorProfile.includes(
            fixtureBase + '/icon.png'),
            'color-profile reads back real: ' + out.colorProfile);
          assert.ok(out.enableBackground.includes(
            fixtureBase + '/icon.png'),
            'enable-background reads back real: ' +
            out.enableBackground);
          assert.ok(out.textData.includes('/plain-text') &&
            out.commentData.includes('/comment') &&
            out.otherPiData.includes(fixtureBase + '/other'),
            'ordinary text, comment and other instructions ' +
            'stand as written');
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const byId = {};
            for (const entry of raw) {
              if (entry.attrs.id &&
                  entry.attrs.id.startsWith('t98-')) {
                byId[entry.attrs.id] = entry.attrs;
              }
            }
            for (const id of ['t98-caption', 't98-colgroup',
              't98-col']) {
              assert.ok(byId[id] &&
                byId[id].background.includes('/sj/') &&
                !byId[id].background.includes(fixtureBase),
                id + ' background stands proxied raw: ' +
                JSON.stringify(byId[id]));
            }
            assert.ok(byId['t98-img'] &&
              byId['t98-img'].src.includes('/sj/') &&
              !byId['t98-img'].src.includes(fixtureBase),
              'SVG image src stands proxied raw: ' +
              JSON.stringify(byId['t98-img']));
            assert.ok(byId['t98-rect'] &&
              byId['t98-rect']['color-profile'].includes('/sj/') &&
              byId['t98-rect']['enable-background']
                .includes('/sj/') &&
              !JSON.stringify(byId['t98-rect'])
                .includes(fixtureBase),
              'presentation attributes stand proxied raw: ' +
              JSON.stringify(byId['t98-rect']));
          }
          await assertNoDirect(direct, 600,
            'no NEW-T98 case reaches the fixture origin directly');
        });
      });
  });

  it('NEW-T99: cookie Domain judgement, data: storage namespace and missing name arguments', async () => {
    await withShellTest({ loadPath: '/p3' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T99', page, async () => {
          const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          /* A Domain naming another site, in either dotted
           * form, and a parent of this IP host plant nothing;
           * the own host named exactly stands. */
          const planted = await frame.evaluate(() => {
            document.cookie = 'planted=evil; Domain=localhost; Path=/';
            document.cookie = 'planted2=evil; Domain=.localhost; Path=/';
            document.cookie = 'suffixip=evil; Domain=0.0.1; Path=/';
            document.cookie = 'own=1; Domain=127.0.0.1; Path=/';
            return document.cookie;
          });
          assert.equal(planted, 'own=1',
            'only the own-host cookie stands here: ' + planted);
          await typeAddress(page, otherBase + '/p3');
          await atUrl(page, otherBase + '/p3');
          const frameB = await activeFrame(page);
          const other = await frameB.evaluate(() => {
            const before = document.cookie;
            document.cookie = 'upper=1; Domain=LOCALHOST; Path=/';
            document.cookie = 'traildot=1; Domain=localhost.; Path=/';
            document.cookie = 'normal=1; Domain=localhost; Path=/';
            document.cookie = 'upper=; Domain=LOCALHOST; Path=/; Max-Age=0';
            return { before, after: document.cookie };
          });
          assert.equal(other.before, '',
            'no planted cookie reached the other site: ' +
            other.before);
          assert.equal(other.after, 'traildot=1; normal=1',
            'upper-case and trailing-dot Domain forms name ' +
            'the same cookie: ' + other.after);
          await typeAddress(page, fixtureBase + '/p3');
          await atUrl(page, fixtureBase + '/p3');
          const frameA = await activeFrame(page);
          const out = await frameA.evaluate(async () => {
            const res = {};
            localStorage.setItem('secret', 'A-secret');
            sessionStorage.setItem('ssecret', 'A-ssecret');
            const run = (code) => new Promise((resolve) => {
              const h = (e) => {
                if (e.data && 't99' in e.data) {
                  removeEventListener('message', h);
                  resolve(e.data.t99);
                }
              };
              addEventListener('message', h);
              const f = document.createElement('iframe');
              f.src = 'data:text/html,' + encodeURIComponent(
                '<script>' + code + '<' + '/script>');
              document.body.appendChild(f);
              setTimeout(() => resolve('timeout'), 4000);
            });
            res.dataSelf = await run(
              'try{parent.postMessage({t99:[localStorage.getItem("secret"),' +
              'sessionStorage.getItem("ssecret")]},"*")}' +
              'catch(e){parent.postMessage({t99:"err:"+e.name},"*")}');
            /* The about:blank child of a data: document stands
             * on the data: document's opaque origin: it reads
             * neither the embedder's local nor session entry,
             * and what it writes the data: document itself
             * reads back. */
            res.dataAboutChild = await run(
              'var f=document.createElement("iframe");f.src="about:blank";' +
              'document.documentElement.appendChild(f);' +
              'setTimeout(()=>{try{var w=f.contentWindow;' +
              'var seen=[w.localStorage.getItem("secret"),' +
              'w.sessionStorage.getItem("ssecret")];' +
              'w.localStorage.setItem("fromchild","yes");' +
              'parent.postMessage({t99:[seen,' +
              'localStorage.getItem("fromchild")]},"*")}' +
              'catch(e){parent.postMessage({t99:"err:"+e.name},"*")}},300);');
            /* Two data: documents share no namespace, and a
             * data: document reads and sets no cookie. */
            res.dataSet = await run(
              'localStorage.setItem("shared","from-data1");' +
              'document.cookie="dc=1; Path=/";' +
              'parent.postMessage({t99:document.cookie},"*")');
            res.dataGet = await run(
              'parent.postMessage({t99:[localStorage.getItem("shared"),' +
              'document.cookie]},"*")');
            /* A missing name argument stands missing, as a
             * browser refuses it, instead of naming an
             * "undefined" entry in this site's namespace; an
             * explicit undefined still converts to the name
             * "undefined". */
            const t = async (label, fn) => {
              try { res[label] = String(await fn()); }
              catch (e) { res[label] = 'throw:' + e.name; }
            };
            await t('idbOpenNoArg', () => indexedDB.open());
            await t('idbDeleteNoArg', () => indexedDB.deleteDatabase());
            await t('idbDbs', async () =>
              (await indexedDB.databases()).map((d) => d.name).join(','));
            await t('cachesOpenNoArg', async () => caches.open());
            await t('cachesHasNoArg', async () => caches.has());
            await t('cachesDeleteNoArg', async () => caches.delete());
            await t('cachesKeys', async () => (await caches.keys()).join(','));
            await t('bcNoArg', () => new BroadcastChannel().name);
            await t('locksNoArg', async () => navigator.locks.request());
            await t('storageGetNoArg', () => localStorage.getItem());
            await t('storageSetOneArg', () => localStorage.setItem('onlykey'));
            await t('storageRemoveNoArg', () => localStorage.removeItem());
            await t('storageKeyNoArg', () => localStorage.key());
            await t('idbOpenUndefined', () => new Promise((resolve, reject) => {
              const r = indexedDB.open(undefined);
              r.onsuccess = () => {
                const n = r.result.name;
                r.result.close();
                resolve('opened:' + n);
              };
              r.onerror = () => reject(r.error);
            }));
            return res;
          });
          assert.deepEqual(out.dataSelf, [null, null],
            'a data: document reads no embedder storage');
          assert.deepEqual(out.dataAboutChild, [[null, null], 'yes'],
            'the about:blank child of a data: document ' +
            'inherits the data: namespace, not the embedder');
          assert.equal(out.dataSet, '',
            'a data: document sets and reads no cookie');
          assert.deepEqual(out.dataGet, [null, ''],
            'two data: documents share no storage namespace');
          for (const label of ['idbOpenNoArg', 'idbDeleteNoArg',
              'cachesOpenNoArg', 'cachesHasNoArg', 'cachesDeleteNoArg',
              'bcNoArg', 'locksNoArg', 'storageGetNoArg',
              'storageSetOneArg', 'storageRemoveNoArg',
              'storageKeyNoArg']) {
            assert.equal(out[label], 'throw:TypeError',
              label + ' refuses a missing name argument');
          }
          assert.equal(out.idbDbs, '',
            'no "undefined" database was created: ' + out.idbDbs);
          assert.equal(out.cachesKeys, '',
            'no "undefined" cache was created: ' + out.cachesKeys);
          assert.equal(out.idbOpenUndefined, 'opened:undefined',
            'an explicit undefined still names "undefined"');
          /* A same-site clear() reaches the other tab, key by
           * key, with the sender's real address as the event
           * url; the shell origin's own clear reaches no
           * proxied document. */
          await frameA.evaluate(() => localStorage.setItem('k1', 'A'));
          await typeAddress(page, fixtureBase + '/p2', { alt: true });
          await waitForTabCount(page, 2);
          await atUrl(page, fixtureBase + '/p2');
          const frameA2 = await activeFrame(page);
          await frameA2.evaluate(() => {
            window.__t99ev = [];
            addEventListener('storage', (e) =>
              window.__t99ev.push([e.key, e.newValue, e.url]));
          });
          await frameA.evaluate(() => localStorage.clear());
          await frameA2.waitForFunction(
            () => window.__t99ev.length >= 2,
            null, { timeout: 5000, polling: 100 });
          const events = await frameA2.evaluate(() => window.__t99ev);
          assert.ok(events.every((e) => e[2] === fixtureBase + '/p3'),
            'storage events name the sender real address: ' +
            JSON.stringify(events));
          assert.ok(events.some((e) => e[0] === 'k1' && e[1] === null),
            'the clear reached the other tab: ' +
            JSON.stringify(events));
          await frameA2.evaluate(() => { window.__t99ev = []; });
          await page.evaluate(() => localStorage.clear());
          await page.waitForTimeout(700);
          assert.deepEqual(
            await frameA2.evaluate(() => window.__t99ev), [],
            'the shell origin clear reaches no proxied document');
          await assertNoDirect(direct, 600,
            'no NEW-T99 case reaches the fixture origin directly');
        });
      });
  });

  it('NEW-T122: a parser-attached declarative shadow root loads through the proxy', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T122', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const real = fixtureBase + '/favicon.ico?dsd=1';
          // Neither shadow root is inserted by a DOM call a
          // scrub could stand in front of: the parser attaches
          // each as it parses the srcdoc / document.write
          // markup, and the image inside starts loading from
          // the attribute as the browser holds it.
          const out = await frame.evaluate(async (real) => {
            const waitFor = async (read) => {
              for (let i = 0; i < 100; i++) {
                const value = read();
                if (value) return value;
                await new Promise((res) => setTimeout(res, 100));
              }
              return null;
            };
            const srcdoc = document.createElement('iframe');
            srcdoc.srcdoc = '<div id="dsd-srcdoc">' +
              '<template shadowrootmode="open">' +
              '<img id="dsd-srcdoc-img" src="' + real + '">' +
              '</template></div>';
            document.body.appendChild(srcdoc);
            const written = document.createElement('iframe');
            document.body.appendChild(written);
            const writtenDoc = written.contentDocument;
            writtenDoc.open();
            writtenDoc.write('<div id="dsd-write">' +
              '<template shadowrootmode="open">' +
              '<img id="dsd-write-img" src="' + real + '">' +
              '</template></div>');
            writtenDoc.close();
            const loaded = async (hostOf, mustLoad) => {
              const img = await waitFor(() => {
                const host = hostOf();
                const el = host && host.shadowRoot &&
                  host.shadowRoot.querySelector('img');
                return el && el.complete &&
                  (!mustLoad || el.naturalWidth > 0) ? el : null;
              });
              return img ? img.getAttribute('src') : null;
            };
            const srcdocImg = await loaded(() =>
              srcdoc.contentDocument &&
              srcdoc.contentDocument
                .getElementById('dsd-srcdoc'), true);
            /* An element load in an about:blank document
             * fails instead of reaching the site (the
             * documented limitation a plain img there stands
             * under too); what stands judged here is that it
             * settles without ever naming the real address
             * to the browser. */
            const writeImg = await loaded(() =>
              writtenDoc.getElementById('dsd-write'), false);
            return {
              srcdocShadow: !!(srcdoc.contentDocument &&
                srcdoc.contentDocument
                  .getElementById('dsd-srcdoc')?.shadowRoot),
              writeShadow: !!writtenDoc
                .getElementById('dsd-write')?.shadowRoot,
              srcdocImg,
              writeImg,
            };
          }, real);
          assert.equal(out.srcdocShadow, true,
            'the srcdoc parser attached the shadow root');
          assert.equal(out.writeShadow, true,
            'the document.write parser attached the shadow root');
          // The images loaded (the wait above) and read back
          // as the real address the page wrote.
          assert.equal(out.srcdocImg, real);
          assert.equal(out.writeImg, real);
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            for (const id of ['dsd-srcdoc-img', 'dsd-write-img']) {
              const img = raw.find((item) => item.attrs.id === id);
              assert.ok(img, id + ' stands in the raw DOM');
              assert.ok(img.attrs.src &&
                !img.attrs.src.includes(fixtureBase),
                'the raw src names no real address: ' +
                img.attrs.src);
            }
          }
          await assertNoDirect(direct, 600,
            'no NEW-T122 case reaches the fixture origin ' +
            'directly');
        });
      });
  });

});
