/*
 * Media playback in a proxied page: real WebM/MP4/WAV payloads
 * play, a background tab keeps playing, MediaSession artwork is
 * handed to the browser as data addresses with no real path or
 * query in any request, audible autoplay waits for an interaction
 * with the site (or a delegating embed), and site mute reaches
 * media in an open shadow root. A muted / volume descriptor
 * the page defines on an element, or on the prototype, does
 * not pass the autoplay gate, hide the audible state or take
 * the site mute's write, and audible playback in a shadow
 * tree the page creates is held as playback in the document
 * is. Deleting a site's data forgets the interaction that
 * let it autoplay (NEW-T96).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  frameOf,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import { pollUntil } from '../support/stable.mjs';

/* Deletes one origin's site data from Settings, as NEW-T23
 * does, leaving the Settings tab in front. */
async function deleteSiteData(page, origin, tabCount) {
  await typeAddress(page, 'yoroxy://settings', { alt: true });
  await waitForTabCount(page, tabCount);
  await waitForActiveTab(page,
    (t) => t.url === 'yoroxy://settings' && t.loadState !== 'loading');
  const settings = await activeFrame(page);
  await settings.evaluate((o) => {
    location.hash = '#site=' + encodeURIComponent(o);
  }, origin);
  await settings.waitForSelector('[data-action="delete-site-data"]',
    { timeout: 10000 });
  await settings.click('[data-action="delete-site-data"]');
  await settings.waitForSelector('#confirm-dialog[open]');
  await settings.click('#confirm-dialog button[value="confirm"]');
  await settings.waitForFunction(() =>
    /Deleted/.test(document.getElementById('site-status').textContent),
    null, { timeout: 15000, polling: 100 });
}

describe('media playback', () => {
  it('NEW-T24: real media plays, artwork carries no real address, and a background tab keeps playing', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T24', page, async () => {
        const requests = [];
        page.on('request', (req) => requests.push(req.url()));
        await loadFixturePath(page, fixtureBase, '/media-probe');
        const frame = await activeFrame(page);

        // The muted videos are real files and really play.
        const videos = await frame.evaluate(async () => {
          const out = {};
          for (const id of ['webm', 'mp4']) {
            const el = document.getElementById(id);
            await el.play();
            out[id] = { duration: el.duration, readyState: el.readyState };
          }
          return out;
        });
        for (const id of ['webm', 'mp4']) {
          assert.ok(videos[id].duration > 1.5,
            `${id} has a real duration (${videos[id].duration})`);
          assert.equal(videos[id].readyState, 4, `${id} can play through`);
        }
        await frame.waitForFunction(
          () => document.getElementById('webm').currentTime > 0.2 &&
            document.getElementById('mp4').currentTime > 0.2,
          null, { timeout: 15000, polling: 100 });

        // Artwork in relative, absolute and cross-origin form is
        // fetched through the proxy and handed over as data
        // addresses; the page still reads its own values back, and
        // no request carries the real path or query in plaintext.
        await frame.evaluate(() => {
          const origin = new URL(document.baseURI).origin;
          navigator.mediaSession.metadata = new MediaMetadata({
            title: 'Probe',
            chapterInfo: [{
              title: 'Chapter', startTime: 0,
              artwork: [{ src: '/icon.png?chapter-secret=1' }],
            }],
            artwork: [
              { src: '/icon.png?artwork-secret=relative' },
              { src: origin + '/icon.png?artwork-secret=absolute' },
              { src: window.__crossOrigin +
                  '/icon.png?artwork-secret=cross' },
            ],
          });
        });
        await frame.waitForFunction(
          () => {
            const native = window.__nativeArtwork();
            return native && native.length === 3 &&
              native.every((src) => src.startsWith('data:image/'));
          },
          null, { timeout: 15000, polling: 100 });
        const pageArtwork = await frame.evaluate(
          () => navigator.mediaSession.metadata.artwork
            .map((a) => a.src));
        assert.ok(pageArtwork[0].includes('artwork-secret=relative'),
          'the page reads its own artwork back');
        // A chapter's artwork never stands natively in its real
        // form where the browser carries chapterInfo: with no
        // native setter (Chromium) a chapter image that would
        // need a fetch is dropped at construction, and where a
        // setter stands it is handed over as data:. The page
        // reads its own address back either way.
        await frame.waitForTimeout(1000);
        const chapter = await frame.evaluate(() => {
          const md = navigator.mediaSession.metadata;
          return {
            native: window.__nativeChapterArtwork(),
            page: md.chapterInfo
              ? md.chapterInfo.map((c) =>
                  c.artwork.map((a) => a.src))
              : null,
          };
        });
        if (chapter.native !== null) {
          assert.ok(chapter.native.flat().every(
            (src) => src.startsWith('data:image/')),
            'chapter artwork is data: or dropped natively: ' +
              JSON.stringify(chapter.native));
          assert.ok(chapter.page[0][0].includes('chapter-secret=1'),
            'the page reads its own chapter artwork back');
        }
        assert.ok(requests.length > 0,
          'requests were captured for the artwork check');
        assert.ok(
          !requests.some((url) => url.includes('artwork-secret') ||
            url.includes('chapter-secret') ||
            url.includes('/icon.png')),
          'no request carries the artwork path or query in plaintext');

        // Audible playback in a background tab keeps going: the
        // tab frame is hidden, not policy-denied.
        await frame.locator('h1').click();
        await frame.evaluate(async () => {
          await document.getElementById('wav').play();
        });
        const before = await frame.evaluate(
          () => document.getElementById('wav').currentTime);
        await page.click('#new-tab-btn');
        const background = await pollUntil(
          () => frame.evaluate(() => {
            const wav = document.getElementById('wav');
            return { paused: wav.paused, currentTime: wav.currentTime };
          }),
          (state) => !state.paused &&
            state.currentTime > before + 0.5,
          { message: 'playback advanced in the background' });
        assert.equal(background.paused, false,
          'the background tab is still playing');
        assert.ok(background.currentTime > before + 0.5,
          `playback advanced in the background ` +
          `(${before} -> ${background.currentTime})`);
      });
    });
  });

  it('NEW-T25: audible autoplay waits for the site, and a bare cross-origin embed delegates nothing', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T25', page, async () => {
        await loadFixturePath(page, fixtureBase, '/media-probe');
        const frame = await activeFrame(page);

        // No interaction with this site yet: audible play is
        // refused as a browser refuses autoplay, muted play and
        // a suspended AudioContext are the standing state.
        const before = await frame.evaluate(async () => {
          const out = {};
          const wav = document.getElementById('wav');
          try { await wav.play(); out.audible = 'ok'; }
          catch (err) { out.audible = err.name; }
          wav.muted = true;
          try { await wav.play(); out.muted = 'ok'; }
          catch (err) { out.muted = err.name; }
          wav.pause(); wav.muted = false;
          const ctx = new AudioContext();
          ctx.resume().catch(() => {});
          await new Promise((resolve) => setTimeout(resolve, 300));
          out.audioContext = ctx.state;
          await ctx.close();
          return out;
        });
        assert.equal(before.audible, 'NotAllowedError',
          'audible autoplay is refused before any interaction');
        assert.equal(before.muted, 'ok', 'muted playback still plays');
        assert.equal(before.audioContext, 'suspended',
          'WebAudio starts suspended before any interaction');

        // Interacting with the site itself lets it play audibly.
        // This also gives the embeds below the standing a real
        // page has when it embeds a player: the browser's own
        // autoplay allowance for a delegating embed rests on the
        // embedding document's interaction, not on the shell
        // operation that loaded the site, whose activation
        // expires. The bare embed is judged after the interaction
        // too, so delegation is the only difference between them.
        await frame.locator('h1').click();
        const after = await frame.evaluate(async () => {
          const wav = document.getElementById('wav');
          try { await wav.play(); return 'ok'; }
          catch (err) { return err.name; }
        });
        assert.equal(after, 'ok',
          'audible playback plays after interacting with the site');

        // A bare cross-origin embed delegates nothing: no
        // fullscreen, no EME, no clipboard write, no audible
        // autoplay; muted playback still works. The probe runs
        // inside the embed, reached through the frame tree: the
        // embedding page itself cannot read a cross-origin
        // frame's window, and that refusal is the isolation
        // working, not a load failure to wait out.
        await frame.evaluate(async () => {
          const iframe = document.createElement('iframe');
          iframe.id = 'inner-bare';
          iframe.name = 'inner-bare';
          iframe.src = window.__crossOrigin + '/media-inner';
          document.body.appendChild(iframe);
          await new Promise((resolve) => {
            iframe.addEventListener('load', resolve, { once: true });
          });
        });
        const bareFrame = frame.childFrames()
          .find((child) => child.name() === 'inner-bare');
        assert.ok(bareFrame, 'the bare embed frame is present');
        await bareFrame.waitForFunction(
          () => window.__innerProbe,
          null, { timeout: 15000, polling: 100 });
        const bare = await bareFrame.evaluate(
          () => window.__innerProbe());
        assert.equal(bare.fullscreenEnabled, false,
          'a bare embed has no fullscreen');
        assert.notEqual(bare.fullscreen, 'ok',
          'a bare embed cannot go fullscreen');
        assert.notEqual(bare.eme, 'ok', 'a bare embed has no EME');
        assert.notEqual(bare.clipboardWrite, 'ok',
          'a bare embed cannot write the clipboard');
        assert.equal(bare.audiblePlay, 'NotAllowedError',
          'a bare embed cannot autoplay audibly');
        assert.equal(bare.mutedPlay, 'ok',
          'a bare embed can still play muted');

        // The same embed with delegation named gets fullscreen
        // and audible autoplay back.
        await frame.evaluate(async () => {
          const iframe = document.createElement('iframe');
          iframe.id = 'inner-allowed';
          iframe.name = 'inner-allowed';
          iframe.allow = 'autoplay; fullscreen';
          iframe.src = window.__crossOrigin + '/media-inner';
          document.body.appendChild(iframe);
          await new Promise((resolve) => {
            iframe.addEventListener('load', resolve, { once: true });
          });
        });
        const allowedFrame = frame.childFrames()
          .find((child) => child.name() === 'inner-allowed');
        assert.ok(allowedFrame, 'the delegating embed frame is present');
        await allowedFrame.waitForFunction(
          () => window.__innerProbe,
          null, { timeout: 15000, polling: 100 });
        const allowed = await allowedFrame.evaluate(async () => {
          const out = { fullscreenEnabled: document.fullscreenEnabled };
          const audio = document.getElementById('inner-audio');
          try { await audio.play(); out.audiblePlay = 'ok'; }
          catch (err) { out.audiblePlay = err.name; }
          audio.pause();
          return out;
        });
        assert.equal(allowed.fullscreenEnabled, true,
          'a delegating embed has fullscreen');
        assert.equal(allowed.audiblePlay, 'ok',
          'a delegating embed can autoplay audibly');
      });
    });
  });

  it('NEW-T26: site mute and the audible state reach media in an open shadow root', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T26', page, async () => {
        await loadFixturePath(page, fixtureBase, '/media-probe');
        const tabs = await tabsInfo(page);
        const frame = await frameOf(page, tabs[0].id);

        await frame.locator('h1').click();
        await frame.evaluate(async () => {
          await window.__shadowAudio.play();
        });
        const speaker = page.locator('.tab .tab-audio');
        await speaker.waitFor({ state: 'visible', timeout: 15000 });
        assert.ok((await tabsInfo(page))[0].audible,
          'shadow media makes the tab audible');

        await speaker.click();
        await frame.waitForFunction(
          () => window.__shadowAudio.muted,
          null, { timeout: 15000, polling: 100 });

        await speaker.click();
        await frame.waitForFunction(
          () => !window.__shadowAudio.muted,
          null, { timeout: 15000, polling: 100 });
      });
    });
  });

  it('NEW-T92: a spoofed muted / volume descriptor passes neither the autoplay gate nor the site mute, and shadow playback is held', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T92', page, async () => {
        await loadFixturePath(page, fixtureBase, '/media-probe');
        const tabs = await tabsInfo(page);
        const frame = await frameOf(page, tabs[0].id);

        // Before any interaction with the site: an own muted /
        // volume descriptor reading silent, and a prototype
        // muted getter reading silent, each still refuse
        // audible play, the medium itself standing unmuted.
        const gate = await frame.evaluate(async () => {
          const wav = document.getElementById('wav');
          const nativeMuted = Object.getOwnPropertyDescriptor(
            HTMLMediaElement.prototype, 'muted');
          const attempt = async () => {
            try { await wav.play(); return 'ok'; }
            catch (err) { return err.name; }
          };
          const out = {};
          Object.defineProperty(wav, 'muted',
            { value: true, configurable: true });
          out.ownMuted = await attempt();
          out.ownMutedNative = nativeMuted.get.call(wav);
          delete wav.muted;
          Object.defineProperty(wav, 'volume',
            { value: 0, configurable: true });
          out.ownVolume = await attempt();
          delete wav.volume;
          Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
            get: () => true, set: nativeMuted.set, configurable: true,
          });
          out.protoMuted = await attempt();
          Object.defineProperty(
            HTMLMediaElement.prototype, 'muted', nativeMuted);
          out.paused = wav.paused;
          return out;
        });
        assert.deepEqual(gate, {
          ownMuted: 'NotAllowedError', ownMutedNative: false,
          ownVolume: 'NotAllowedError', protoMuted: 'NotAllowedError',
          paused: true,
        }, 'a spoofed silent descriptor does not pass the gate: ' +
          JSON.stringify(gate));

        // Shadow playback no play() call started audibly: a
        // muted play in a closed tree made audible by unmuting,
        // and an autoplay attribute in an open tree, are each
        // paused as they start, as in the document.
        const shadow = await frame.evaluate(async () => {
          const out = {};
          const host = document.createElement('div');
          document.body.appendChild(host);
          const root = host.attachShadow({ mode: 'closed' });
          const a = document.createElement('audio');
          a.src = '/media.wav'; a.loop = true; a.muted = true;
          root.appendChild(a);
          await a.play();
          a.muted = false;
          await new Promise((resolve) => setTimeout(resolve, 400));
          out.closedUnmutePaused = a.paused;
          a.pause(); host.remove();
          const host2 = document.createElement('div');
          document.body.appendChild(host2);
          const root2 = host2.attachShadow({ mode: 'open' });
          const b = document.createElement('audio');
          b.src = '/media.wav'; b.loop = true; b.autoplay = true;
          root2.appendChild(b);
          await new Promise((resolve) => setTimeout(resolve, 800));
          out.openAutoplayPaused = b.paused;
          b.pause(); host2.remove();
          return out;
        });
        assert.deepEqual(shadow, {
          closedUnmutePaused: true, openAutoplayPaused: true,
        }, 'shadow playback is held: ' + JSON.stringify(shadow));

        // After interacting, the medium plays; a spoofed muted
        // descriptor and a stand-in audioTracks of length 0
        // neither hide the audible state nor take the site
        // mute's write, and unmuting restores the page's own
        // unmuted state.
        await frame.locator('h1').click();
        await frame.evaluate(async () => {
          const wav = document.getElementById('wav');
          const nativeMuted = Object.getOwnPropertyDescriptor(
            HTMLMediaElement.prototype, 'muted');
          window.__nativeMuted = () => nativeMuted.get.call(wav);
          await wav.play();
          Object.defineProperty(wav, 'muted',
            { value: true, configurable: true });
          Object.defineProperty(wav, 'audioTracks',
            { value: { length: 0 }, configurable: true });
        });
        const speaker = page.locator('.tab .tab-audio');
        await speaker.waitFor({ state: 'visible', timeout: 15000 });
        assert.ok((await tabsInfo(page))[0].audible,
          'the tab reads audible under a spoofed muted descriptor');
        await speaker.click();
        await frame.waitForFunction(
          () => window.__nativeMuted(),
          null, { timeout: 15000, polling: 100 });
        await speaker.click();
        await frame.waitForFunction(
          () => !window.__nativeMuted(),
          null, { timeout: 15000, polling: 100 });
      });
    });
  });

  it('NEW-T96: deleting site data forgets the interaction that let the site autoplay', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T96', page, async () => {
        await loadFixturePath(page, fixtureBase, '/media-probe');
        const frame = await activeFrame(page);
        // Interacting with the site lets a later document of it
        // autoplay audibly (NEW-T25).
        await frame.locator('h1').click();
        await deleteSiteData(page, new URL(fixtureBase).origin, 2);
        await typeAddress(page, fixtureBase + '/media-probe',
          { alt: true });
        await waitForTabCount(page, 3);
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().loadState ===
            'loaded',
          null, { timeout: 20000, polling: 100 });
        const fresh = await activeFrame(page);
        assert.equal(await fresh.evaluate(async () => {
          const wav = document.getElementById('wav');
          try { await wav.play(); wav.pause(); return 'ok'; }
          catch (err) { return err.name; }
        }), 'NotAllowedError',
        'audible autoplay waits again after site-data deletion');
      });
    });
  });
});
