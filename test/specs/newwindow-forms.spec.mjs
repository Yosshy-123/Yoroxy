/*
 * Forms: GET/POST submission with target=_blank, and programmatic
 * form.submit(). T-28 / T-29.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  tabsInfo,
  activeFrame,
  frameOf,
  waitForTabCount,
  waitForTabTitle,
  withShellTest,
} from '../support/shell.mjs';

describe('new-window: forms', () => {
  it('T-28: a GET form and a programmatic form.submit(), both target=_blank, open a foreground tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-28', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#fget-btn');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Search hello world');
        let tabs = await tabsInfo(page);
        assert.equal(tabs[1].title, 'Search hello world');

        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.click('#fprog-btn'); // document.getElementById('fprog').submit()
        await waitForTabCount(page, 3);
        await waitForTabTitle(page, 'Search prog');

        // the opener's own form target attribute is restored afterwards
        assert.equal(await frame.getAttribute('#fpost', 'target'), '_blank');

        // a form with no target navigates the same tab
        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.click('#fself-btn');
        await page.waitForFunction(() => window.Yoroxy.shell.tabs.getTabs()[0].title === 'Search selfq', null, {
          timeout: 15000, polling: 100,
        });
        assert.equal((await tabsInfo(page)).length, 3);
      });
    });
  });

  it('T-29: a POST form with target=_blank delivers a real POST to the new tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-29', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#fpost-btn');
        await waitForTabCount(page, 2);
        let timer;
        const gotTitle = await Promise.race([
          waitForTabTitle(page, 'Post result', { timeout: 30000 }).then(() => true),
          new Promise((r) => {
            timer = setTimeout(() => r(false), 30000);
          }),
        ]).finally(() => clearTimeout(timer));
        assert.ok(gotTitle, 'expected the POST result page to load in the new tab');
        const tabs = await tabsInfo(page);
        const postTab = tabs.find((t) => t.title === 'Post result');
        const postFrame = await frameOf(page, postTab.id);
        assert.equal(await postFrame.textContent('#method'), 'POST');
        assert.equal(await postFrame.textContent('#body'), 'a=1');
      });
    });
  });

  it('NEW-T12: a submitter formaction (and formmethod) decides where a POST form goes', async () => {
    await withShellTest({ loadPath: '/form-action' }, async (page) => {
      await withFailureArtifacts('NEW-T12', page, async () => {
        const frame = await activeFrame(page);
        // The form's own action is /p3; only the submitter's formaction
        // points at /post, so landing on the POST echo proves the
        // submitter won.
        await frame.click('#fa-btn');
        await waitForTabCount(page, 2);
        // Creating the receiving tab and posting into it is the slowest
        // step in this file under parallel load, so the title waits
        // here get a wider margin than the usual 15 s.
        await waitForTabTitle(page, 'Post result', { timeout: 30000 });
        let tabs = await tabsInfo(page);
        let postFrame = await frameOf(page, tabs.find((t) => t.title === 'Post result').id);
        assert.deepEqual(
          await postFrame.evaluate(() => [
            document.getElementById('method').textContent,
            document.getElementById('body').textContent,
          ]),
          ['POST', 'a=1'],
        );

        // The opener's attributes are restored after the submission.
        // They are read in the page's main world: the page's own
        // getAttribute reports the real URL, while the underlying
        // attribute holds the proxied form.
        await page.click('.tab:nth-child(1)');
        const opener = await activeFrame(page);
        assert.deepEqual(
          await opener.evaluate(() => [
            document.getElementById('fa').getAttribute('action'),
            document.getElementById('fa-btn').getAttribute('formaction'),
          ]),
          ['/p3', '/post'],
        );

        // formmethod=post on a GET form is honoured the same way.
        await opener.click('#fm-btn');
        await waitForTabCount(page, 3);
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getTabs().filter((t) => t.title === 'Post result').length === 2,
          null,
          { timeout: 30000, polling: 100 },
        );
        tabs = await tabsInfo(page);
        const second = tabs.filter((t) => t.title === 'Post result')[1];
        postFrame = await frameOf(page, second.id);
        assert.deepEqual(
          await postFrame.evaluate(() => [
            document.getElementById('method').textContent,
            document.getElementById('body').textContent,
          ]),
          ['POST', 'b=2'],
        );
      });
    });
  });

  it('T-29b: named GET and POST form targets claim and reuse their tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-29b', page, async () => {
        let frame = await activeFrame(page);
        await frame.evaluate(() => {
          const make = (id, method, action, target, name, value) => {
            const form = document.createElement('form');
            form.id = id;
            form.method = method;
            form.action = action;
            form.target = target;
            const input = document.createElement('input');
            input.name = name;
            input.value = value;
            const button = document.createElement('button');
            button.id = id + '-btn';
            button.textContent = 'go';
            form.append(input, button);
            document.body.appendChild(form);
          };
          make('fget-named', 'get', '/search', 'formname', 'q', 'namedget');
          make('fpost-named', 'post', '/post', 'postname', 'a', '1');
        });

        await frame.click('#fget-named-btn');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Search namedget');
        let tabs = await tabsInfo(page);
        assert.equal(tabs[1].name, 'formname');

        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.click('#fget-named-btn');
        await waitForTabTitle(page, 'Search namedget');
        tabs = await tabsInfo(page);
        assert.equal(tabs.length, 2, 'the GET form reuses its named tab');
        assert.ok(tabs[1].active);

        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        // A Ctrl-click POST submission claims its name from the
        // background, as a Ctrl-click link does.
        await frame.click('#fpost-named-btn', { modifiers: ['Control'] });
        await waitForTabCount(page, 3);
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getTabs()
            .some((t) => t.name === 'postname' && t.title === 'Post result'),
          null,
          { timeout: 30000, polling: 100 },
        );
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].active, 'the Ctrl-click POST tab is in the background');
        assert.equal(tabs[2].name, 'postname');

        await frame.click('#fpost-named-btn');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().name === 'postname',
          null,
          { timeout: 15000, polling: 100 },
        );
        tabs = await tabsInfo(page);
        assert.equal(tabs.length, 3, 'the POST form reuses its named tab');
        const postFrame = await frameOf(page, tabs[2].id);
        assert.equal(await postFrame.textContent('#method'), 'POST');
        assert.equal(await postFrame.textContent('#body'), 'a=1');
      });
    });
  });
});
