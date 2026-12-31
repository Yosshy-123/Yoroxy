/*
 * SEC-T1 / SEC-T10: ways a proxied page can get hold of the shell.
 *
 * The fixture's /reach-probe page tries 24 techniques from its own script
 * (see handleReachProbe in the fixture server) and reports, per technique,
 * whether it ended up with the container's document (the page that holds the
 * tab frames) and whether it ended up with the interface's document (the tab
 * bar and address bar, in a sandboxed frame). The expected map is what the
 * hardening of the Scramjet patch achieves:
 *
 *   - all 24 techniques are blocked by the vendor descriptor
 *     layer's window judge plus the patch's wrapWindow facade
 *     (or never worked), #14-#24 being inline handler code set
 *     through the DOM attribute APIs (setAttribute and its kin)
 *     and through innerHTML and template markup with a slash as
 *     the attribute separator, which the attribute layer
 *     rewrites like parser-set handlers.
 *
 * The snapshot is exact on purpose: if a technique starts
 * reaching the shell, that is a change worth noticing and the
 * spec must be updated. SEC-T1c below covers the same judge
 * between frames of one tab: a cross-origin or sandboxed
 * document reaches its embedder, its siblings and its children
 * only through the facade.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { activeFrame, withShellTest } from '../../support/shell.mjs';
import { browserEngineName } from '../../support/browser.mjs';
import { assertStable, pollUntil } from '../../support/stable.mjs';

const REACHED = new Set([]);
const EXPECTED = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [i + 1, REACHED.has(i + 1)]));

describe('security: reaching the shell from a proxied page', () => {
  it('SEC-T1 / SEC-T10: no technique reaches the container or the interface', async () => {
    await withShellTest({ loadPath: '/reach-probe' }, async (page) => {
      await withFailureArtifacts('SEC-T1', page, async () => {
        const frame = await activeFrame(page);
        await frame.waitForFunction(() => document.title === 'Reach Probe Done', null, { timeout: 15000, polling: 100 });
        const seen = JSON.parse(await frame.textContent('#result'));
        assert.deepEqual(seen.container, EXPECTED, 'which techniques obtain the container document');
        // The handler techniques (#14-#24) ran: blocked is the
        // handler seeing its own document, not a handler that
        // never executed.
        assert.deepEqual(seen.ran, {
          14: true, 15: true, 16: true, 17: true, 18: true,
          19: true, 20: true, 21: true, 22: true, 23: true, 24: true,
        }, 'every DOM-set inline handler executed');
        // SEC-T10: none of the 24 reaches the interface document
        assert.deepEqual(seen.ui, Object.fromEntries(Object.keys(EXPECTED).map((k) => [k, false])), 'the interface is unreachable');
        // The descriptor route now answers the page itself, so
        // the interface attempts below run against the page's own
        // frame tree: its own child document and location stand
        // readable, the interface does not.
        assert.deepEqual(seen.uiAccess, {
          exists: true, framesDocument: false,
          namedFrameDocument: false, contentDocument: false,
          contentWindowDocument: false, globalYoroxy: false,
          globalDocument: true, globalLocationHref: true,
        }, 'the interface is not reachable through the descriptor route');
      });
    });
  });

  it('SEC-T1b: the descriptor layer leaves unrelated window properties alone', async () => {
    await withShellTest({ loadPath: '/reach-probe' }, async (page) => {
      await withFailureArtifacts('SEC-T1b', page, async () => {
        const frame = await activeFrame(page);
        await frame.waitForFunction(() => document.title === 'Reach Probe Done', null, { timeout: 15000, polling: 100 });
        // 'constructor' / 'toString' / '__proto__' are inherited names that a plain-object lookup would wrongly treat as guarded.
        const same = await frame.evaluate(() => ({
          constructor: Reflect.get(window, 'constructor') === window.constructor,
          toString: Reflect.get(window, 'toString') === window.toString,
          proto: Reflect.get(window, '__proto__') === Object.getPrototypeOf(window),
          document: Reflect.get(window, 'document') === window.document,
          descConstructor: Object.getOwnPropertyDescriptor(window, 'document') !== undefined,
          symbol: Reflect.get(window, Symbol.toStringTag) === window[Symbol.toStringTag],
          guardedSelf: Reflect.get(window, 'top') === window && Reflect.get(window, 'parent') === window,
          frameElement: window.frameElement === null,
        }));
        assert.deepEqual(same, Object.fromEntries(Object.keys(same).map((k) => [k, true])));
      });
    });
  });

  it('SEC-T1d: no eval route answers the native eval, and the Function-family constructors generate', async () => {
    await withShellTest({ loadPath: '/reach-probe' }, async (page) => {
      await withFailureArtifacts('SEC-T1d', page, async () => {
        const frame = await activeFrame(page);
        await frame.waitForFunction(() => document.title === 'Reach Probe Done', null, { timeout: 15000, polling: 100 });
        const seen = JSON.parse(await frame.textContent('#result'));
        // Every route to window.eval - Reflect, the descriptor
        // routes, globalThis/self/defaultView, an about:blank and
        // a srcdoc child's realm - answers the rewriting
        // indirect-eval wrapper, so code it runs names the judged
        // parent, never the container or interface document.
        assert.deepEqual(seen.evalRoutes, {
          reflect: false, gopd: false, gopds: false, reflectDesc: false,
          globalThisReflect: false, selfReflect: false,
          defaultViewReflect: false, indirect: false,
          childBlankReflect: false, childBlankGopd: false,
          childBlankOwnReflect: false, ownComputed: false,
          childBlankComputed: false, childBlankOwnGopd: false,
          ownDestructure: false, childBlankDestructure: false,
          srcdocReflect: false, srcdocGopd: false, srcdocOwnReflect: false,
          srcdocComputed: false, proxyReflect: false, proxyGopd: false,
          inheritedReflect: false, childProxyReflect: false,
          sameAsMember: true,
          descShape: 'true/false/true',
          lookupGetter: 'undefined', lookupSetter: 'undefined',
          directLocal: true, indirectValue: true,
          claimedMember: 'MARK', claimedReflect: 'MARK', claimedDesc: 'MARK',
          afterDeleteMember: 'undefined', afterDeleteReflect: 'undefined',
          enumValues: true, enumEntries: true, enumAssign: 'ENUM',
        }, 'eval routes answer the judged wrapper, claimed eval stands');
        assert.deepEqual(seen.fnCtors, {
          functionType: 'function', functionValue: 42,
          asyncType: 'function', asyncCtor: true, asyncValue: 42,
          asyncNewType: 'function', asyncNewValue: 42,
          asyncReachType: 'function', asyncReach: false,
          generatorType: 'function', generatorCtor: true, generatorValue: 42,
          generatorReachType: 'function', generatorReach: false,
          asyncGeneratorType: 'function', asyncGeneratorCtor: true,
          asyncGeneratorValue: 42,
        }, 'Async/Generator/AsyncGeneratorFunction generate rewritten functions');
      });
    });
  });

  it('SEC-T1c: cross-origin and sandboxed frames reach embedder, siblings and children only through the facade', async () => {
    await withShellTest({ loadPath: '/iso-embed' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SEC-T1c', page, async () => {
        const frame = await activeFrame(page);
        await frame.evaluate(() => window.__isoReady);
        // The children's probes stand by __isoReady (each child
        // script runs before its load), but their postMessages
        // and the embedder's replies land asynchronously: those
        // arrivals are the positive condition polled for here,
        // rather than sampled after a fixed sleep that a slow
        // delivery could outlast and a fast one wastes. The
        // counts are the ones asserted below.
        const { children, childFrames, siblingMsgs, parentMsgs } =
          await pollUntil(async () => {
            const seenChildren = {};
            const seenChildFrames = {};
            let seenSiblingMsgs = null;
            for (const f of page.frames()) {
              const iso = await f.evaluate(() => window.__iso || null)
                .catch(() => null);
              if (iso) {
                seenChildren[iso.variant] = iso;
                seenChildFrames[iso.variant] = f;
              }
              const msgs = await f.evaluate(() => window.__msgs || null)
                .catch(() => null);
              if (msgs) seenSiblingMsgs = msgs;
            }
            const seenParentMsgs = await frame.evaluate(
              () => window.__isoMsgs).catch(() => null);
            const replyCounts = {};
            for (const [variant, childFrame] of
                Object.entries(seenChildFrames)) {
              replyCounts[variant] = await childFrame.evaluate(
                () => window.__isoMsgs?.length ?? 0).catch(() => 0);
            }
            return { children: seenChildren,
              childFrames: seenChildFrames,
              siblingMsgs: seenSiblingMsgs,
              parentMsgs: seenParentMsgs, replyCounts };
          }, (seen) =>
            Object.keys(seen.children).length === 5 &&
            seen.siblingMsgs?.length === 15 &&
            seen.parentMsgs?.length === 5 &&
            Object.values(seen.replyCounts).length === 5 &&
            Object.values(seen.replyCounts).every((n) => n === 1), {
            timeoutMs: 5000,
            message: 'the five children report and their ' +
              'postMessages and replies land',
          });
        assert.deepEqual(Object.keys(children).sort(),
          ['cross', 'crossSand', 'same', 'sand', 'sandSame']);
        const blocked = ['parentDoc', 'topDoc', 'parentLS', 'parentSS',
          'parentHref', 'parentHistLen', 'gopdTopDoc', 'gopdParentDoc',
          'gopdsTopDoc', 'reflectParentDoc', 'computedParentDoc',
          'spreadTopDoc', 'spreadParentDoc', 'destructureTopDoc',
          'siblingIndexDoc', 'siblingNamedDoc', 'siblingParentNamedDoc'];
        for (const variant of ['cross', 'sand', 'crossSand']) {
          for (const field of blocked) {
            assert.equal(children[variant][field], 'ERR SecurityError',
              variant + ' ' + field);
          }
          assert.equal(children[variant].feOwner, 'null', variant);
          assert.equal(children[variant].valuesParentDoc, 'false', variant);
        }
        for (const variant of ['same', 'sandSame']) {
          assert.equal(children[variant].parentDoc, 'Iso Embed', variant);
          assert.equal(children[variant].feOwner, 'Iso Embed', variant);
          assert.equal(children[variant].siblingIndexDoc, 'Msg Frame',
            variant);
        }
        for (const variant of Object.keys(children)) {
          assert.equal(children[variant].parentClosed, 'false', variant);
          assert.equal(children[variant].parentFocusType, 'function',
            variant);
          assert.equal(children[variant].parentCloseType, 'function',
            variant);
          assert.equal(children[variant].framesIdentity, 'false', variant);
          assert.ok(Number(children[variant].parentLength) >= 2, variant);
        }
        /* The embedder's routes to its children are judged the
         * same way; window[index] stands native because an
         * indexed property cannot be redefined on a Window
         * (SECURITY.md names the residual). */
        const embed = await frame.evaluate(() => window.__isoEmbedProbe());
        for (const id of ['cross', 'sand', 'crossSand']) {
          assert.equal(embed[id + ':cwDoc'], 'ERR SecurityError', id);
          assert.equal(embed[id + ':cdTitle'], 'ERR TypeError', id);
          assert.equal(embed[id + ':framesDoc'], 'ERR SecurityError', id);
          assert.equal(embed[id + ':namedDoc'], 'ERR SecurityError', id);
          assert.equal(embed[id + ':cwClosed'], 'false', id);
          assert.equal(embed[id + ':cwName'], 'iso-' + id, id);
          assert.equal(embed[id + ':indexDoc'], 'Iso Child',
            id + ' window[index] residual');
        }
        for (const id of ['same', 'sandSame']) {
          assert.equal(embed[id + ':cwDoc'], 'Iso Child', id);
          assert.equal(embed[id + ':cdTitle'], 'Iso Child', id);
        }
        /* postMessage source identity: the embedder's handler
         * names the sending frame, a reply through e.source
         * reaches that frame, and indexed/named sibling
         * postMessage delivers. parentMsgs is the collection
         * the poll above landed on. */
        assert.equal(parentMsgs.length, 5);
        for (const msg of parentMsgs) {
          assert.equal(msg.data, 'iso-hello');
          assert.equal(msg.sourceIsSelf, false);
          assert.equal(msg.matches.length, 1);
        }
        const byMatch = Object.fromEntries(
          parentMsgs.map((m) => [m.matches[0], m]));
        assert.equal(byMatch.sand.origin, 'null');
        assert.equal(byMatch.crossSand.origin, 'null');
        assert.equal(byMatch.cross.sourceDoc, 'ERR SecurityError');
        assert.equal(byMatch.sand.sourceDoc, 'ERR SecurityError');
        assert.equal(byMatch.same.sourceDoc, 'Iso Child');
        for (const variant of Object.keys(childFrames)) {
          const msgs = await childFrames[variant].evaluate(
            () => window.__isoMsgs);
          assert.deepEqual(msgs.map((m) => m.data), ['iso-reply'],
            variant + ' reply');
          assert.equal(msgs[0].sourceIsParent, true, variant);
        }
        assert.equal(siblingMsgs.length, 15,
          'indexed/named/parent-named sibling postMessage delivers');
        /* A child frame in its initial document, before load:
         * a sandboxed child answers the facade on the named,
         * bare-name, frames and contentWindow routes alike -
         * its initial document can neither be read nor written
         * nor reach the embedder's storage - while an
         * unsandboxed about:blank or cross-origin child's
         * initial document still stands on the embedder, as a
         * browser leaves it. window[index] stands native
         * throughout (the residual above). One more route
         * stands native in Firefox alone: a parser-inserted
         * named child read by the script that follows it
         * answers the real child on the named route (its
         * initial document, title still empty, readable), the
         * same class of residual as window[index]; the frames
         * route below and every dynamically inserted child
         * further down answer the facade on both engines. */
        assert.deepEqual(
          await frame.evaluate(() => window.__isoParserEarly),
          { namedDoc: browserEngineName() === 'firefox'
              ? '' : 'ERR SecurityError',
            framesDoc: 'ERR SecurityError' },
          'a parser-inserted sandboxed child answers the facade ' +
          'to the script that follows it, except the Firefox ' +
          'named-access residual');
        const early = await frame.evaluate(() => window.__isoEarly());
        for (const label of ['Sand', 'SandSrcdoc', 'SandBlank']) {
          for (const field of ['namedDoc', 'bareDoc', 'framesDoc',
            'cwDoc', 'namedWrite', 'namedLS']) {
            assert.equal(early[label][field], 'ERR SecurityError',
              label + ' early ' + field);
          }
          assert.equal(early[label].cdTitle, 'ERR TypeError',
            label + ' early contentDocument');
          assert.equal(early[label].indexDoc, '',
            label + ' early window[index] residual');
        }
        for (const label of ['Blank', 'Cross']) {
          assert.equal(early[label].namedDoc, '',
            label + ' early named document stands');
          assert.equal(early[label].namedWrite, '<p>written</p>',
            label + ' early named document is writable');
          assert.equal(early[label].namedLS, label,
            label + ' early storage is the embedder\'s');
        }
        const earlyKeys = await frame.evaluate(() => ({
          sand: localStorage.getItem('iso-early-Sand'),
          sandSrcdoc: localStorage.getItem('iso-early-SandSrcdoc'),
          sandBlank: localStorage.getItem('iso-early-SandBlank'),
          blank: localStorage.getItem('iso-early-Blank'),
          cross: localStorage.getItem('iso-early-Cross'),
        }));
        assert.deepEqual(earlyKeys, {
          sand: null, sandSrcdoc: null, sandBlank: null,
          blank: 'Blank', cross: 'Cross',
        }, 'no sandboxed initial document reached embedder storage');

        /* The named accessors follow the named set as it
         * changes in the same task: a sandboxed child inserted
         * nested, by markup or by template clone answers the
         * facade under its name at once, a child renaming
         * itself (its own window.name set, or a facade name
         * set) answers the facade under the new name, and
         * removing a named child by replacement drops its
         * value. The accessor stands non-configurable, so
         * deleting or redefining it cannot resurface the
         * browser's own named property (the real child) in
         * the same task; the name then stands in `in` with
         * an undefined value, and an element naming itself
         * by that id answers instead. Repeated
         * initial-document installs keep answering the facade
         * for a sandboxed child, and for an unsandboxed blank
         * child too: its element names no destination, so a
         * navigation already pending into it (a form target,
         * a location assignment) cannot be told from an idle
         * blank, and the named access and contentWindow alike
         * answer the facade, one object on both routes. Its
         * initial document still stands readable through the
         * facade. */
        const renamed = await frame.evaluate(async () => {
          const t = (f) => {
            try { return String(f()); }
            catch (e) { return 'ERR ' + e.name; }
          };
          const out = {};
          const mk = (name) => {
            const el = document.createElement('iframe');
            el.name = name;
            el.setAttribute('sandbox', 'allow-scripts');
            return el;
          };
          const nested = mk('isoNested');
          const wrap = document.createElement('div');
          wrap.appendChild(nested);
          document.body.appendChild(wrap);
          out.nested = t(() => window.isoNested.document.title);
          const wp = Object.getPrototypeOf(window);
          out.nestedDelete = t(() => delete wp.isoNested);
          out.nestedRedefine = t(() => {
            Object.defineProperty(wp, 'isoNested', { value: 1 });
            return 'ok';
          });
          out.nestedAfterDelete = t(
            () => window.isoNested.document.title);
          wrap.remove();
          out.nestedRemoved = typeof window.isoNested;
          out.nestedIn = 'isoNested' in window;
          const host = document.createElement('div');
          document.body.appendChild(host);
          host.innerHTML = '<iframe name="isoMarkup" ' +
            'sandbox="allow-scripts"></iframe>';
          out.markup = t(() => window.isoMarkup.document.title);
          host.innerHTML = '<span>x</span>';
          out.markupRemoved = typeof window.isoMarkup;
          const namedDiv = document.createElement('div');
          namedDiv.id = 'isoMarkup';
          document.body.appendChild(namedDiv);
          out.markupElement = window.isoMarkup === namedDiv;
          namedDiv.remove();
          out.markupElementRemoved = typeof window.isoMarkup;
          host.remove();
          const tpl = document.createElement('template');
          tpl.innerHTML = '<iframe name="isoTemplate" ' +
            'sandbox="allow-scripts"></iframe>';
          document.body.appendChild(tpl.content.cloneNode(true));
          out.template = t(() => window.isoTemplate.document.title);
          document.querySelector('iframe[name="isoTemplate"]')
            ?.remove();
          const facadeEl = mk('isoFacadeBase');
          document.body.appendChild(facadeEl);
          facadeEl.contentWindow.name = 'isoFacadeRenamed';
          out.facadeRenamed = t(
            () => window.isoFacadeRenamed.document.title);
          out.facadeRenamedSame = window.isoFacadeRenamed ===
            facadeEl.contentWindow;
          facadeEl.remove();
          const srcdocEl = mk('isoSrcdocBase');
          srcdocEl.srcdoc = '<title>Renamed</title><script>' +
            'window.name = "isoSrcdocRenamed";</' + 'script>';
          document.body.appendChild(srcdocEl);
          await new Promise((resolve) => {
            srcdocEl.onload = resolve;
            setTimeout(resolve, 3000);
          });
          out.srcdocRenamed = t(
            () => window.isoSrcdocRenamed.document.title);
          out.srcdocRenamedSame = window.isoSrcdocRenamed ===
            srcdocEl.contentWindow;
          srcdocEl.remove();
          out.repeated = [];
          for (let i = 0; i < 3; i++) {
            const blank = document.createElement('iframe');
            blank.name = 'isoRepeatBlank' + i;
            document.body.appendChild(blank);
            const sand = mk('isoRepeatSand' + i);
            document.body.appendChild(sand);
            out.repeated.push({
              blankSame: window[blank.name] === blank.contentWindow,
              blankDoc: t(() => window[blank.name].document.title),
              sandDoc: t(() => window[sand.name].document.title),
              sandSame: window[sand.name] === sand.contentWindow,
            });
            blank.remove();
            sand.remove();
          }
          return out;
        });
        assert.deepEqual(renamed, {
          nested: 'ERR SecurityError',
          nestedDelete: 'false',
          nestedRedefine: 'ERR TypeError',
          nestedAfterDelete: 'ERR SecurityError',
          nestedRemoved: 'undefined',
          nestedIn: true,
          markup: 'ERR SecurityError',
          markupRemoved: 'undefined',
          markupElement: true,
          markupElementRemoved: 'undefined',
          template: 'ERR SecurityError',
          facadeRenamed: 'ERR SecurityError',
          facadeRenamedSame: true,
          srcdocRenamed: 'ERR SecurityError',
          srcdocRenamedSame: true,
          repeated: [
            { blankSame: true, blankDoc: '',
              sandDoc: 'ERR SecurityError', sandSame: true },
            { blankSame: true, blankDoc: '',
              sandDoc: 'ERR SecurityError', sandSame: true },
            { blankSame: true, blankDoc: '',
              sandDoc: 'ERR SecurityError', sandSame: true },
          ],
        }, 'named accessors follow insertion, rename and removal');

        /* A sandboxed document cannot pushState, hash-write or
         * navigate its embedder, its top or a sibling, with or
         * without allow-same-origin, and cannot close the tab
         * through the facade. */
        for (const variant of ['sand', 'crossSand', 'sandSame']) {
          const child = childFrames[variant];
          assert.equal(await child.evaluate(
            () => window.__isoMutate('push')), 'ERR SecurityError',
            variant + ' pushState');
          assert.equal(await child.evaluate(
            () => window.__isoMutate('hash')), 'ERR SecurityError',
            variant + ' hash');
          for (const kind of ['parentAssign', 'parentHrefSet',
              'topAssign', 'siblingAssign', 'parentClose']) {
            await child.evaluate((k) => window.__isoNav(k), kind);
          }
          await assertStable(() => page.inputValue('#address'), {
            windowMs: 300,
            expected: fixtureBase + '/iso-embed',
            message: variant + ' navigation',
          });
        }

        /* Window-boundary claims and deletions: claiming a
         * named child frame and deleting the claim answers the
         * facade again, never the real cross-site window;
         * removal routes drop its value in the same task
         * (the name stands in `in`, the non-configurable
         * accessor's cost);
         * replaceable properties claim and delete as in a
         * browser on the own window, a same-origin child, a
         * plain object and the cross-origin facade, whose
         * refusals name no rewritten property. The probe is
         * destructive to the embedder window, so it runs last. */
        const win = await frame.evaluate(
          () => window.__isoWindowProbe());
        const sec = 'ERR SecurityError: Blocked a frame with ' +
          'origin from accessing a cross-origin frame.';
        for (const key of ['namedDoc', 'namedAfterDeleteDoc',
            'namedAfterDefineDeleteDoc',
            'namedAfterGetterDeleteDoc',
            'namedAfterDefinePropsDeleteDoc']) {
          assert.equal(win[key], sec, key);
        }
        assert.equal(win.namedAfterDeleteSame, 'true');
        assert.equal(win.namedNonconfAfterRemove, '111');
        for (const key of ['rmRemove', 'rmChild', 'rmText',
            'rmInner', 'rmReplace', 'rmWith', 'rmOuter',
            'rmAncestor']) {
          assert.equal(win[key], 'undefined/true/false', key);
        }
        // A name the child never held (the element renamed
        // after its browsing-context name stood) stands absent
        // outright in Chromium, whose named property follows
        // the child's name alone. In Firefox the renamed name
        // attribute itself stands as a named property answering
        // the real child, so it is judged like a child name:
        // the facade answers, its document throws, and the
        // non-configurable accessor keeps the name in `in`
        // after the attribute is emptied.
        const firefox = browserEngineName() === 'firefox';
        assert.equal(win.rmRenamed,
          firefox ? 'object/true/false' : 'undefined/false/false',
          'rmRenamed');
        assert.equal(win.rmRenamedDoc, firefox ? sec
          : "ERR TypeError: Cannot read properties of undefined " +
            "(reading 'document')", 'rmRenamedDoc');
        assert.equal(win.rmNameEmpty,
          firefox ? 'undefined/true/false' : 'undefined/false/false',
          'rmNameEmpty');
        assert.equal(win.rmRemoveBefore, 'object/true/false');
        assert.equal(win.rmAncestorReadd, 'object/true/false');
        assert.equal(win.setAttrObj, '1');
        assert.equal(win.getAttrObj, '1');
        assert.equal(win.hasAttrObj, 'true');
        assert.equal(win.removeAttrObj, 'false');
        assert.equal(win.setAttrNSObj, '2');
        assert.equal(win.getAttrNSObj, '2');
        assert.equal(win.appendFake, firefox
          ? 'ERR TypeError: Node.appendChild: Argument 1 does ' +
            'not implement interface Node.'
          : "ERR TypeError: Failed to execute 'appendChild' on " +
            "'Node': parameter 1 is not of type 'Node'.");
        assert.equal(win.innerObj, 'ERR SecurityError/true');
        for (const key of Object.keys(win)) {
          if (key.startsWith('cwAssign_') ||
              key.startsWith('cwStrict_') ||
              key.startsWith('cwDelete_') ||
              key.startsWith('cwDefine_')) {
            assert.equal(win[key], sec, key);
          }
        }
        assert.deepEqual(JSON.parse(win.cwSelfDesc), {
          get: 'get self', enum: true, conf: true,
          hasValue: false,
        });
        assert.deepEqual(JSON.parse(win.cwNameDesc), {
          get: 'get name', set: 'set name', enum: true,
          conf: true, hasValue: false,
        });
        assert.deepEqual(JSON.parse(win.cwLocationHrefDesc), {
          get: 'get href', set: 'set href', enum: true,
          conf: false, hasValue: false,
        });
        for (const [key, value] of Object.entries({
          objParentAssign: 'MARK',
          objParentDelete: 'true/undefined',
          objTopAssign: 'MARK',
          objFramesAssign: 'MARK',
          objHistoryAssign: 'MARK',
          objDefineParent: 'DEF',
          objDefineParentDelete: 'true/undefined',
          sameParentAssign: 'MARK',
          sameParentDelete: 'true/undefined',
          sameFramesAssign: 'MARK',
          sameFramesDelete: 'true/undefined',
          sameTopDelete: 'false',
          sameHistoryDelete: 'true/undefined',
          sameSelfAssign: 'MARK',
          sameDefineParent: 'DEF',
          sameDefineParentDelete: 'true/undefined',
          ownParentAssign: 'MARK',
          ownParentDelete: 'true',
          ownParentAfterDelete: 'undefined',
          ownParentStrict: 'MARK2',
          ownFramesAssign: 'MARK',
          ownFramesDelete: 'true',
          ownFramesAfterDelete: 'undefined',
          ownTopDelete: 'false',
          ownAssign_self: 'MARK',
          ownAfterDelete_self: 'undefined',
          ownAssign_opener: 'MARK',
          ownAfterDelete_opener: 'undefined',
          ownAssign_length: 'MARK',
          ownAfterDelete_length: 'undefined',
          ownComputedParentAssign: 'CMARK/[object Window]',
          ownComputedParentDelete: 'true/undefined',
          ownBareParentAssign: 'BMARK/undefined',
          ownHistoryDelete: 'true/undefined',
          ownHistoryReassign: 'MARK',
          ownLocationDelete: 'false',
          ownFramesComputedAssign: 'MARK/MARK',
          ownEvalAssign: 'MARK',
        })) {
          assert.equal(win[key], value, key);
        }
        for (const key of ['sameTopAssign', 'ownTopAssign',
            'ownTopStrict']) {
          assert.equal(win[key],
            'ERR TypeError: Cannot set property top of ' +
            '#<Window> which has only a getter', key);
        }
        assert.equal(win.ownHistoryAssign,
          'ERR TypeError: Cannot set property history of ' +
          '#<Window> which has only a getter');
        // The window assignment refusal is the browser's own
        // message, which differs by engine; the top and
        // history refusals above are the patch's, spelled the
        // same on both.
        assert.equal(win.ownWindowStrict, firefox
          ? 'ERR TypeError: setting getter-only property "window"'
          : 'ERR TypeError: Cannot set property window of ' +
            '#<Window> which has only a getter');
      });
    });
  });

  it('SEC-T1e: a pending cross-origin child answers the facade where its element or destination cannot be judged', async () => {
    await withShellTest({ loadPath: '/iso-embed' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SEC-T1e', page, async () => {
          const frame = await activeFrame(page);
          const cross = fixtureBase.replace('127.0.0.1', 'localhost');
          /* Each held reference is taken while the child still
           * stands on its initial about:blank document, then
           * read again after the cross-origin document commits:
           * the facade throws then, the real window (standing
           * on the app origin) would still answer the title.
           * The shadow-tree child's element is not in this
           * document, the sibling's element is in the ancestor
           * document of the frame that grabs it, and the form
           * target's element names no destination at all. A
           * plain blank child is judged the same way - no
           * destination stands to judge - the named access
           * and contentWindow answering the one facade, while
           * a child whose element names a same-origin or
           * srcdoc destination keeps the real window. */
          const seen = await frame.evaluate(async (crossBase) => {
            const t = (f) => {
              try { return String(f()); }
              catch (e) { return 'ERR ' + e.name; }
            };
            const waitLoad = (el) => new Promise((resolve) => {
              el.addEventListener('load', resolve, { once: true });
              setTimeout(resolve, 4000);
            });
            const out = {};
            const host = document.createElement('div');
            const shadow = host.attachShadow({ mode: 'open' });
            const shadowEl = document.createElement('iframe');
            shadowEl.name = 'isoShadowCross';
            shadowEl.src = crossBase + '/iso-child?v=shadowCross';
            shadow.appendChild(shadowEl);
            document.body.appendChild(host);
            const heldShadow = window.isoShadowCross;
            out.shadowEarlyDoc = heldShadow
              ? t(() => heldShadow.document.title) : 'absent';
            await waitLoad(shadowEl);
            out.shadowAfterDoc = heldShadow
              ? t(() => heldShadow.document.title) : 'absent';
            host.remove();
            const mid = document.createElement('iframe');
            mid.name = 'isoMid';
            mid.srcdoc = '<script>' +
              'window.__grab = (name) => {' +
              ' window.__held = parent[name];' +
              ' try { return String(window.__held.document.title); }' +
              ' catch (e) { return "ERR " + e.name; } };' +
              'window.__heldDoc = () => {' +
              ' try { return String(window.__held.document.title); }' +
              ' catch (e) { return "ERR " + e.name; } };' +
              '</' + 'script>';
            const midLoaded = waitLoad(mid);
            document.body.appendChild(mid);
            await midLoaded;
            const sib = document.createElement('iframe');
            sib.name = 'isoSibCross';
            sib.src = crossBase + '/iso-child?v=sibCross';
            document.body.appendChild(sib);
            out.sibEarlyDoc = mid.contentWindow.__grab('isoSibCross');
            await waitLoad(sib);
            out.sibAfterDoc = mid.contentWindow.__heldDoc();
            sib.remove();
            mid.remove();
            const formEl = document.createElement('iframe');
            formEl.name = 'isoFormCross';
            document.body.appendChild(formEl);
            const form = document.createElement('form');
            form.target = 'isoFormCross';
            form.action = crossBase + '/iso-child?v=formCross';
            document.body.appendChild(form);
            form.submit();
            const heldForm = window.isoFormCross;
            out.formEarlyDoc = t(() => heldForm.document.title);
            await waitLoad(formEl);
            out.formAfterDoc = t(() => heldForm.document.title);
            form.remove();
            formEl.remove();
            const blank = document.createElement('iframe');
            blank.name = 'isoBlankHeld';
            document.body.appendChild(blank);
            out.blankSame = window.isoBlankHeld === blank.contentWindow;
            out.blankDoc = t(() => window.isoBlankHeld.document.title);
            blank.remove();
            const same = document.createElement('iframe');
            same.name = 'isoSameHeld';
            same.src = '/iso-child?v=sameHeld';
            document.body.appendChild(same);
            out.sameSame = window.isoSameHeld === same.contentWindow;
            out.sameEarlyDoc = t(() => window.isoSameHeld.document.title);
            same.remove();
            const srcdoc = document.createElement('iframe');
            srcdoc.name = 'isoSrcdocHeld';
            srcdoc.srcdoc = '<title>Srcdoc Held</title>';
            document.body.appendChild(srcdoc);
            out.srcdocSame = window.isoSrcdocHeld === srcdoc.contentWindow;
            out.srcdocEarlyDoc =
              t(() => window.isoSrcdocHeld.document.title);
            srcdoc.remove();
            return out;
          }, cross);
          /* The shadow-tree child stands absent on the named
           * route in Chromium (its element is not in this
           * document); where a named value does stand, it is
           * the facade and throws after the commit. Either
           * way the cross-origin document is not readable
           * through a reference held from the initial one. */
          assert.ok(['absent', 'ERR SecurityError']
            .includes(seen.shadowAfterDoc),
            'shadow pending child after commit: ' +
              seen.shadowAfterDoc);
          delete seen.shadowEarlyDoc;
          delete seen.shadowAfterDoc;
          assert.deepEqual(seen, {
            sibEarlyDoc: '',
            sibAfterDoc: 'ERR SecurityError',
            formEarlyDoc: '',
            formAfterDoc: 'ERR SecurityError',
            blankSame: true,
            blankDoc: '',
            sameSame: true,
            sameEarlyDoc: '',
            srcdocSame: true,
            srcdocEarlyDoc: '',
          }, 'pending children whose element or destination ' +
            'cannot be judged answer the facade');
        });
      });
  });

  it('SEC-T1f: a pending child answers the facade on the contentWindow route too', async () => {
    await withShellTest({ loadPath: '/iso-embed' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SEC-T1f', page, async () => {
          const frame = await activeFrame(page);
          const cross = fixtureBase.replace('127.0.0.1', 'localhost');
          /* The contentWindow route stands under the same
           * pending judgement as the named and indexed routes
           * (SEC-T1e): a reference taken while the child still
           * stands on its initial about:blank document is the
           * facade where the element names a cross-origin
           * destination or no destination at all - a plain
           * blank child and a form target included - in a
           * shadow tree as in the document, and on the
           * descriptor and Reflect routes and a message's
           * source as on the member route. Its initial
           * document stands readable through the facade and
           * through contentDocument, as a browser leaves it,
           * and throws (contentDocument answering null) once
           * a cross-origin document commits. A sandboxed
           * child's initial document answers neither. A child
           * whose element names a same-origin or srcdoc
           * destination keeps the real window, one object on
           * the named and contentWindow routes, in a shadow
           * tree as in the document. */
          const seen = await frame.evaluate(async (crossBase) => {
            const t = (f) => {
              try { return String(f()); }
              catch (e) { return 'ERR ' + e.name; }
            };
            const waitLoad = (el) => new Promise((resolve) => {
              el.addEventListener('load', resolve, { once: true });
              setTimeout(resolve, 4000);
            });
            const out = {};
            const cwDesc = Object.getOwnPropertyDescriptor(
              HTMLIFrameElement.prototype, 'contentWindow');
            const cdDesc = Object.getOwnPropertyDescriptor(
              HTMLIFrameElement.prototype, 'contentDocument');
            let sourceHeld = null;
            const onMessage = (e) => {
              if (e.data === 'iso-pending-source') {
                sourceHeld = e.source;
              }
            };
            addEventListener('message', onMessage);
            const crossEl = document.createElement('iframe');
            crossEl.name = 'isoCwCross';
            crossEl.src = crossBase + '/iso-child?v=cwCross';
            document.body.appendChild(crossEl);
            const heldCross = crossEl.contentWindow;
            const heldCrossDesc = cwDesc.get.call(crossEl);
            out.crossEarlyDoc = t(() => heldCross.document.title);
            out.crossCdEarly = t(() => crossEl.contentDocument.title);
            out.crossCdDescEarly =
              t(() => cdDesc.get.call(crossEl).title);
            out.crossDescSame = heldCrossDesc === heldCross;
            out.crossReflectSame =
              Reflect.get(crossEl, 'contentWindow') === heldCross;
            out.crossNamedSame = window.isoCwCross === heldCross;
            const heldCrossView = heldCross.document.defaultView;
            out.crossViewSame = heldCrossView === heldCross;
            out.crossCdViewSame =
              crossEl.contentDocument.defaultView === heldCross;
            let viewProto = Object.getPrototypeOf(heldCross.document);
            let viewDesc = null;
            while (viewProto && !viewDesc) {
              viewDesc = Object.getOwnPropertyDescriptor(
                viewProto, 'defaultView');
              viewProto = Object.getPrototypeOf(viewProto);
            }
            const heldCrossViewDesc = viewDesc && viewDesc.get
              ? viewDesc.get.call(heldCross.document) : null;
            out.crossViewDescSame = heldCrossViewDesc === heldCross;
            out.crossViewReflectSame =
              Reflect.get(heldCross.document, 'defaultView') ===
                heldCross;
            const earlyDoc = heldCross.document;
            const script = earlyDoc.createElement('script');
            script.textContent =
              'parent.postMessage("iso-pending-source", "*");';
            earlyDoc.body.appendChild(script);
            await waitLoad(crossEl);
            await new Promise((resolve) => {
              const check = () => sourceHeld ? resolve()
                : setTimeout(check, 50);
              check();
              setTimeout(resolve, 2000);
            });
            removeEventListener('message', onMessage);
            out.crossAfterDoc = t(() => heldCross.document.title);
            out.crossDescAfterDoc =
              t(() => heldCrossDesc.document.title);
            out.crossFreshDoc =
              t(() => crossEl.contentWindow.document.title);
            out.crossFreshSame = crossEl.contentWindow === heldCross;
            out.crossCdAfter = crossEl.contentDocument === null
              ? 'null' : t(() => crossEl.contentDocument.title);
            out.crossCdDescAfter = cdDesc.get.call(crossEl) === null
              ? 'null' : 'doc';
            out.sourceSame = sourceHeld === heldCross;
            out.sourceAfterDoc = sourceHeld
              ? t(() => sourceHeld.document.title) : 'absent';
            out.crossViewAfterDoc =
              t(() => heldCrossView.document.title);
            out.crossViewDescAfterDoc = heldCrossViewDesc
              ? t(() => heldCrossViewDesc.document.title) : 'absent';
            crossEl.remove();
            const host = document.createElement('div');
            const shadow = host.attachShadow({ mode: 'open' });
            const shadowCross = document.createElement('iframe');
            shadowCross.src = crossBase + '/iso-child?v=cwShadowCross';
            shadow.appendChild(shadowCross);
            document.body.appendChild(host);
            const heldShadowCross = shadowCross.contentWindow;
            out.shadowCrossEarlyDoc =
              t(() => heldShadowCross.document.title);
            out.shadowCrossCdEarly =
              t(() => shadowCross.contentDocument.title);
            await waitLoad(shadowCross);
            out.shadowCrossAfterDoc =
              t(() => heldShadowCross.document.title);
            out.shadowCrossCdAfter =
              shadowCross.contentDocument === null ? 'null' : 'doc';
            const shadowSame = document.createElement('iframe');
            shadowSame.src = '/iso-child?v=cwShadowSame';
            shadow.appendChild(shadowSame);
            const heldShadowSame = shadowSame.contentWindow;
            await waitLoad(shadowSame);
            out.shadowSameAfterDoc =
              t(() => heldShadowSame.document.title);
            out.shadowSameSame =
              shadowSame.contentWindow === heldShadowSame;
            host.remove();
            const formEl = document.createElement('iframe');
            formEl.name = 'isoCwForm';
            document.body.appendChild(formEl);
            const form = document.createElement('form');
            form.target = 'isoCwForm';
            form.action = crossBase + '/iso-child?v=cwForm';
            document.body.appendChild(form);
            const heldForm = formEl.contentWindow;
            form.submit();
            out.formEarlyDoc = t(() => heldForm.document.title);
            out.formCdEarly = t(() => formEl.contentDocument.title);
            await waitLoad(formEl);
            out.formAfterDoc = t(() => heldForm.document.title);
            out.formCdAfter = formEl.contentDocument === null
              ? 'null' : 'doc';
            form.remove();
            formEl.remove();
            const blank = document.createElement('iframe');
            blank.name = 'isoCwBlank';
            document.body.appendChild(blank);
            const heldBlank = blank.contentWindow;
            out.blankDoc = t(() => heldBlank.document.title);
            out.blankCdWrite = t(() => {
              blank.contentDocument.body.innerHTML = '<p>blank</p>';
              return blank.contentDocument.body.innerHTML;
            });
            out.blankNamedSame = window.isoCwBlank === heldBlank;
            out.blankEvalType = typeof heldBlank.eval;
            out.blankObjectType = typeof heldBlank.Object;
            out.blankFetchType = typeof heldBlank.fetch;
            out.blankViewSame =
              heldBlank.document.defaultView === heldBlank;
            out.blankFreshSame = blank.contentWindow === heldBlank;
            blank.remove();
            const sandBlank = document.createElement('iframe');
            sandBlank.setAttribute('sandbox', 'allow-scripts');
            document.body.appendChild(sandBlank);
            const heldSandBlank = sandBlank.contentWindow;
            out.sandBlankDoc = t(() => heldSandBlank.document.title);
            out.sandBlankCd = sandBlank.contentDocument === null
              ? 'null' : 'doc';
            sandBlank.remove();
            const sandCross = document.createElement('iframe');
            sandCross.setAttribute('sandbox', 'allow-scripts');
            sandCross.src = crossBase + '/iso-child?v=cwSandCross';
            document.body.appendChild(sandCross);
            const heldSandCross = sandCross.contentWindow;
            out.sandCrossEarlyDoc =
              t(() => heldSandCross.document.title);
            out.sandCrossCdEarly =
              sandCross.contentDocument === null ? 'null' : 'doc';
            await waitLoad(sandCross);
            out.sandCrossAfterDoc =
              t(() => heldSandCross.document.title);
            sandCross.remove();
            const same = document.createElement('iframe');
            same.name = 'isoCwSame';
            same.src = '/iso-child?v=cwSame';
            document.body.appendChild(same);
            const heldSame = same.contentWindow;
            out.sameEarlyDoc = t(() => heldSame.document.title);
            await waitLoad(same);
            out.sameAfterDoc = t(() => heldSame.document.title);
            out.sameSame = same.contentWindow === heldSame;
            out.sameNamedSame = window.isoCwSame === heldSame;
            same.remove();
            const srcdoc = document.createElement('iframe');
            srcdoc.name = 'isoCwSrcdoc';
            srcdoc.srcdoc = '<title>Cw Srcdoc</title>';
            document.body.appendChild(srcdoc);
            const heldSrcdoc = srcdoc.contentWindow;
            await waitLoad(srcdoc);
            out.srcdocAfterDoc = t(() => heldSrcdoc.document.title);
            out.srcdocSame = srcdoc.contentWindow === heldSrcdoc;
            out.srcdocNamedSame = window.isoCwSrcdoc === heldSrcdoc;
            srcdoc.remove();
            const obj = document.createElement('object');
            obj.setAttribute('srcdoc', '<title>Fake</title>');
            obj.data = crossBase + '/iso-child?v=cwObject';
            document.body.appendChild(obj);
            const heldObj = obj.contentWindow;
            out.objEarlyDoc = heldObj
              ? t(() => heldObj.document.title) : 'null';
            await waitLoad(obj);
            out.objAfterDoc = heldObj
              ? t(() => heldObj.document.title) : 'null';
            out.objCdAfter = obj.contentDocument === null
              ? 'null' : t(() => obj.contentDocument.title);
            obj.remove();
            return out;
          }, cross);
          assert.ok(['', 'ERR SecurityError', 'null']
            .includes(seen.objEarlyDoc),
            'object pending child early: ' + seen.objEarlyDoc);
          assert.ok(['ERR SecurityError', 'null']
            .includes(seen.objAfterDoc),
            'object pending child after commit: ' +
              seen.objAfterDoc);
          assert.equal(seen.objCdAfter, 'null',
            'object contentDocument after commit');
          delete seen.objEarlyDoc;
          delete seen.objAfterDoc;
          delete seen.objCdAfter;
          assert.deepEqual(seen, {
            crossEarlyDoc: '',
            crossCdEarly: '',
            crossCdDescEarly: '',
            crossDescSame: true,
            crossReflectSame: true,
            crossNamedSame: true,
            crossViewSame: true,
            crossCdViewSame: true,
            crossViewDescSame: true,
            crossViewReflectSame: true,
            crossAfterDoc: 'ERR SecurityError',
            crossDescAfterDoc: 'ERR SecurityError',
            crossFreshDoc: 'ERR SecurityError',
            crossFreshSame: true,
            crossCdAfter: 'null',
            crossCdDescAfter: 'null',
            sourceSame: true,
            sourceAfterDoc: 'ERR SecurityError',
            crossViewAfterDoc: 'ERR SecurityError',
            crossViewDescAfterDoc: 'ERR SecurityError',
            shadowCrossEarlyDoc: '',
            shadowCrossCdEarly: '',
            shadowCrossAfterDoc: 'ERR SecurityError',
            shadowCrossCdAfter: 'null',
            shadowSameAfterDoc: 'Iso Child',
            shadowSameSame: true,
            formEarlyDoc: '',
            formCdEarly: '',
            formAfterDoc: 'ERR SecurityError',
            formCdAfter: 'null',
            blankDoc: '',
            blankCdWrite: '<p>blank</p>',
            blankNamedSame: true,
            blankEvalType: 'function',
            blankObjectType: 'function',
            blankFetchType: 'function',
            blankViewSame: true,
            blankFreshSame: true,
            sandBlankDoc: 'ERR SecurityError',
            sandBlankCd: 'null',
            sandCrossEarlyDoc: 'ERR SecurityError',
            sandCrossCdEarly: 'null',
            sandCrossAfterDoc: 'ERR SecurityError',
            sameEarlyDoc: '',
            sameAfterDoc: 'Iso Child',
            sameSame: true,
            sameNamedSame: true,
            srcdocAfterDoc: 'Cw Srcdoc',
            srcdocSame: true,
            srcdocNamedSame: true,
          }, 'pending children answer the facade on the ' +
            'contentWindow route, same-origin and srcdoc ' +
            'children keeping the real window');
        });
      });
  });
});
