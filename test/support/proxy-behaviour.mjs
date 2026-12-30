/*
 * Helpers shared by the proxy-behaviour spec files (split so each
 * file fits the runner's per-file budget): waiting for a tab to
 * stand at an address, judging that no real browser page opened,
 * watching for direct requests, reading raw attributes over CDP,
 * and driving a contentEditable editor.
 */
import { assertStable } from './stable.mjs';
import { browserEngineName } from './browser.mjs';

export const atUrl = (page, url) =>
  page.waitForFunction(
    (u) => {
      const t = window.Yoroxy.shell.tabs.getActive();
      return t.url === u && t.loadState !== 'loading';
    },
    url,
    { timeout: 15000, polling: 100 }
  );

/* The frame has scrolled its anchor target with this id into view. */
export const atAnchor = (frame, id) =>
  frame.waitForFunction(
    (targetId) => {
      const el = document.getElementById(targetId);
      if (!el) return false;
      const top = el.getBoundingClientRect().top;
      return scrollY > 50 && top > -5 && top < 200;
    },
    id,
    { timeout: 15000, polling: 100 }
  );

export const clickBack = (page) => page.click('#back-btn');
export const clickForward = (page) => page.click('#forward-btn');

/*
 * No real browser page opened, judged over a window rather than
 * at an instant: a real page opened by the click could still be
 * on its way when the shell tab it should have been is already
 * counted, so the flag must stay false while that window passes.
 */
export const assertNoRealPage = (opened) => assertStable(opened, {
  windowMs: 400,
  expected: false,
  message: 'no real browser tab/window should ever open',
});

/* Requests that reach the fixture origin directly, bypassing
 * the proxy: the list a paste, drop or copy must leave empty. */
export const watchDirect = (page, fixtureBase) => {
  const direct = [];
  page.on('request', (req) => {
    try {
      if (new URL(req.url()).origin ===
          new URL(fixtureBase).origin) direct.push(req.url());
    } catch { /* not a URL the fixture could own */ }
  });
  return direct;
};

/*
 * The direct-request list stays empty for the whole window,
 * polled rather than slept past and read once (assertStable).
 * The window each caller passes is the fixed sleep that site
 * waited before: an unproven constant in stable.mjs's sense -
 * nothing measures how long a direct request would take to
 * appear if one were coming, so one slower than the window
 * false-passes. The positive checks around each call (the
 * paste landed, the image inserted, the raw attributes stand
 * proxied) prove the path was alive in that session; they do
 * not prove the window was long enough.
 */
export const assertNoDirect = (direct, windowMs, message) =>
  assertStable(() => [...direct], {
    windowMs,
    expected: [],
    message,
  });

/* Every element's raw attributes and direct text as the
 * browser itself holds them, read over CDP as in NEW-T13
 * (the page realm hands back the real address either way),
 * each with the ids of its ancestors. Chromium only; null
 * elsewhere. */
export const rawAttrEntries = async (page, context) => {
  if (browserEngineName() !== 'chromium') return null;
  const cdp = await context.newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument',
      { depth: -1, pierce: true });
    const entries = [];
    // A template's contents stand in its templateContent
    // fragment, not among its children, and getDocument
    // leaves that fragment's children unexpanded: an address
    // left raw there is one clone away from the document, so
    // each fragment is expanded with requestChildNodes below
    // (a template inside a template likewise).
    const templates = [];
    const walk = (node, ancestors) => {
      const list = node.attributes || [];
      const attrs = {};
      for (let i = 0; i < list.length; i += 2) {
        attrs[list[i]] = list[i + 1];
      }
      const text = (node.children || [])
        .filter((child) => child.nodeType === 3)
        .map((child) => child.nodeValue).join('');
      entries.push({ attrs, ancestors, text });
      const next = attrs.id ? [...ancestors, attrs.id] : ancestors;
      for (const child of node.children || []) walk(child, next);
      if (node.contentDocument) walk(node.contentDocument, next);
      if (node.templateContent) {
        templates.push({ node: node.templateContent, ancestors: next });
      }
      for (const shadow of node.shadowRoots || []) walk(shadow, next);
    };
    walk(root, []);
    while (templates.length > 0) {
      const { node, ancestors } = templates.shift();
      walk(node, ancestors);
      if (!node.childNodeCount) continue;
      const children = await new Promise((resolve) => {
        const onChildNodes = (event) => {
          if (event.parentId !== node.nodeId) return;
          cdp.off('DOM.setChildNodes', onChildNodes);
          resolve(event.nodes);
        };
        cdp.on('DOM.setChildNodes', onChildNodes);
        cdp.send('DOM.requestChildNodes',
          { nodeId: node.nodeId, depth: -1, pierce: true })
          .catch(() => {
            cdp.off('DOM.setChildNodes', onChildNodes);
            resolve([]);
          });
      });
      for (const child of children) walk(child, ancestors);
    }
    return entries;
  } finally {
    await cdp.detach().catch(() => {});
  }
};

/* A contentEditable editor in the page, logging its
 * beforeinput and input events under window[logName]. */
export const makeEditor = (frame, id, html, logName) =>
  frame.evaluate(({ id, html, logName }) => {
    const ed = document.createElement('div');
    ed.id = id;
    ed.contentEditable = 'true';
    ed.innerHTML = html;
    document.body.appendChild(ed);
    window[logName] = [];
    for (const type of ['beforeinput', 'input']) {
      ed.addEventListener(type, (ev) => {
        window[logName].push(type + ':' + (ev.inputType || ''));
      });
    }
  }, { id, html, logName });

export const focusEditorEnd = (frame, id) => frame.evaluate((editorId) => {
  const ed = document.getElementById(editorId);
  ed.focus();
  const sel = getSelection();
  sel.selectAllChildren(ed);
  sel.collapseToEnd();
}, id);

