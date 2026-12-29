/*
 * Media playback in a proxied page: real WebM/MP4/WAV payloads
 * play, a background tab keeps playing, MediaSession artwork is
 * handed to the browser as data addresses with no real path or
 * query in any request, audible autoplay waits for an interaction
 * with the site (or a delegating embed), and site mute reaches
 * media in an open shadow root.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  frameOf,
  loadFixturePath,
  tabsInfo,
  withShellTest,
} from '../support/shell.mjs';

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
        assert.ok(requests.length > 0,
          'requests were captured for the artwork check');
        assert.ok(
          !requests.some((url) => url.includes('artwork-secret') ||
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
        await page.waitForTimeout(1500);
        const background = await frame.evaluate(() => {
          const wav = document.getElementById('wav');
          return { paused: wav.paused, currentTime: wav.currentTime };
        });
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
});
