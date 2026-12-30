/*
 * Compatibility fixture: a WebSocket endpoint on the same http server
 * as the pages (the shape an h2c upgrade offer breaks), a
 * server-sent-events endpoint that records the Last-Event-ID it is
 * reconnected with, a request-header echo, and an upload sink.
 * State is read back over /compat-state and cleared by /compat-reset
 * so a spec can judge what the server actually received.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { page, send } from '../http-helpers.mjs';

const compatState = {
  upgrades: [],
  wsHandshakes: [],
  wsCloses: [],
  sseHits: [],
  echoes: [],
  headers: [],
  /* Live connection counts for the hold endpoints below: how
   * many sockets / streams the origin still holds open, so a
   * spec can judge that a closed or navigated-away document's
   * connections actually ended here, not only in the page.
   * Reset does not zero them: they count what stands. */
  wsOpen: 0,
  sseOpen: 0,
  streamOpen: 0,
};

let sseResponse = null;

export function handleCompatPage(res) {
  send(res, 200, page('Compat', '<h1>Compat</h1>' +
    '<script>' +
    'window.__pageFetch = async (url, method, mode) => {' +
    ' try {' +
    '  const res = await fetch(url, { method: method || "GET",' +
    '   mode: mode || "cors", credentials: "include" });' +
    '  const body = await res.json();' +
    '  return { origin: body.headers.origin ?? null,' +
    '   cookie: body.headers.cookie ?? null };' +
    ' } catch (err) { return { error: String(err) }; } };' +
    'window.__workerFetch = (url, method) => new Promise((resolve, reject) => {' +
    ' const worker = new Worker("/compat-worker.js");' +
    ' const timer = setTimeout(() => reject(new Error("worker timed out")), 10000);' +
    ' worker.onmessage = (e) => { clearTimeout(timer); worker.terminate();' +
    '  resolve(e.data); };' +
    ' worker.onerror = (e) => { clearTimeout(timer);' +
    '  reject(new Error("worker error: " + e.message)); };' +
    ' worker.postMessage({ url: url, method: method || "GET" }); });' +
    /* Every worker kind this document can start, reporting the
     * cookie set its fetch (and, for a dedicated worker, its
     * XHR, EventSource, importScripts and WebSocket) carried. */
    'window.__workerCookies = (kind) => new Promise((resolve) => {' +
    ' const timer = setTimeout(() => resolve({ error: "timeout" }), 10000);' +
    ' const done = (data) => { clearTimeout(timer); resolve(data); };' +
    ' const blobCode = "fetch(\\"/compat-headers?case=worker-blob-fetch\\",' +
    '  { credentials: \\"include\\" }).then((r) => r.json())' +
    '  .then((b) => postMessage({ cookie: b.headers.cookie ?? null }));";' +
    ' let worker, port;' +
    ' if (kind === "dedicated") worker = new Worker("/compat-worker.js");' +
    ' else if (kind === "module")' +
    '  worker = new Worker("/compat-module-worker.js", { type: "module" });' +
    ' else if (kind === "blob" || kind === "blob-module")' +
    '  worker = new Worker(URL.createObjectURL(' +
    '   new Blob([blobCode], { type: "text/javascript" })),' +
    '   kind === "blob-module" ? { type: "module" } : undefined);' +
    ' else if (kind === "shared") {' +
    '  worker = new SharedWorker("/compat-shared-worker.js");' +
    '  port = worker.port; }' +
    ' const target = port || worker;' +
    ' target.onmessage = (e) => done(e.data);' +
    ' worker.onerror = (e) => done({ error: "worker error: " + e.message });' +
    ' if (port) port.start();' +
    ' if (kind === "dedicated") worker.postMessage({ all: true }); });' +
    /* An about:blank child of this document, driven by page script:
     * its fetch/XHR/beacon stand on this document as embedder, and
     * every route to its location answers the judged location, so
     * an assignment through a descriptor, Reflect or a lookup
     * setter navigates through the proxy like member access. */
    'window.__mkAbout = () => {' +
    ' const f = document.createElement("iframe");' +
    ' document.body.appendChild(f); return f; };' +
    'window.__aboutFetch = async () => {' +
    ' const f = window.__mkAbout();' +
    ' const res = await f.contentWindow.fetch(' +
    '  "/compat-headers?case=about-fetch-rel");' +
    ' return { status: res.status, url: res.url }; };' +
    'window.__aboutXhr = () => new Promise((resolve) => {' +
    ' const f = window.__mkAbout();' +
    ' const x = new f.contentWindow.XMLHttpRequest();' +
    ' x.open("GET", "/compat-headers?case=about-xhr-rel");' +
    ' x.onload = () => resolve({ status: x.status,' +
    '  url: x.responseURL });' +
    ' x.onerror = () => resolve({ status: x.status, url: "" });' +
    ' x.send(); });' +
    'window.__aboutBeacon = () => {' +
    ' const f = window.__mkAbout();' +
    ' return f.contentWindow.navigator.sendBeacon(' +
    '  "/compat-headers?case=about-beacon-rel", "x"); };' +
    'window.__aboutBaseUri = () => {' +
    ' const f = window.__mkAbout();' +
    ' return f.contentDocument.baseURI; };' +
    'window.__aboutAssign = (route, base) => {' +
    ' const f = window.__mkAbout(); const w = f.contentWindow;' +
    ' const url = base + "/compat-headers?case=about-assign-" + route;' +
    ' if (route === "ordinary") w.location.href = url;' +
    ' else if (route === "descriptor")' +
    '  Object.getOwnPropertyDescriptor(w, "location")' +
    '   .get.call(w).href = url;' +
    ' else if (route === "reflect")' +
    '  Reflect.get(w, "location").href = url;' +
    ' else if (route === "lookup")' +
    '  w.__lookupSetter__("location").call(w, url);' +
    ' else if (route === "docdescriptor")' +
    '  Object.getOwnPropertyDescriptor(f.contentDocument,' +
    '   "location").get.call(f.contentDocument).href = url;' +
    ' else if (route === "entries")' +
    '  Object.fromEntries(Object.entries(w)).location.href = url;' +
    ' else if (route === "descsetter")' +
    '  Object.getOwnPropertyDescriptor(w, "location")' +
    '   .set.call(w, url);' +
    ' return true; };' +
    'window.__setNoneCookies = async () => {' +
    ' document.cookie = "c-doc-none=x; Path=/; SameSite=None";' +
    ' document.cookie = "c-doc-none-secure=x; Path=/; SameSite=None; Secure";' +
    ' await fetch("/compat-set-none-cookies");' +
    ' return document.cookie; };' +
    '</script>'));
}

/* A worker whose fetch answers with the headers the server saw, so
 * a spec can compare a worker request with a page request. The
 * script load itself is recorded, and an { all: true } message
 * runs every network route a dedicated worker has - fetch, XHR,
 * EventSource, importScripts and WebSocket - so a spec can judge
 * the cookie set each one carries. */
export function handleCompatWorkerScript(req, res) {
  compatState.headers.push({
    path: '/compat-worker.js', method: req.method,
    origin: req.headers.origin ?? null,
    cookie: req.headers.cookie ?? null, storageAccess: null,
  });
  send(res, 200,
    'const cookieOf = async (url) => {' +
    ' const res = await fetch(url, { credentials: "include" });' +
    ' const body = await res.json();' +
    ' return body.headers.cookie ?? null; };' +
    'onmessage = async (e) => {' +
    ' try {' +
    '  if (!e.data.all) {' +
    '   const res = await fetch(e.data.url,' +
    '    { method: e.data.method, credentials: "include" });' +
    '   const body = await res.json();' +
    '   postMessage({ origin: body.headers.origin ?? null,' +
    '    cookie: body.headers.cookie ?? null });' +
    '   return; }' +
    '  const out = {};' +
    '  out.fetch = await cookieOf(' +
    '   "/compat-headers?case=worker-dedicated-fetch");' +
    '  out.xhr = await new Promise((resolve) => {' +
    '   const x = new XMLHttpRequest();' +
    '   x.open("GET", "/compat-headers?case=worker-dedicated-xhr");' +
    '   x.withCredentials = true;' +
    '   x.onload = () => resolve(' +
    '    JSON.parse(x.responseText).headers.cookie ?? null);' +
    '   x.onerror = () => resolve("error"); x.send(); });' +
    '  await new Promise((resolve) => {' +
    '   const es = new EventSource("/compat-sse",' +
    '    { withCredentials: true });' +
    '   es.onmessage = () => { es.close(); resolve(); };' +
    '   es.onerror = () => { es.close(); resolve(); }; });' +
    '  try { importScripts("/compat-imported.js");' +
    '   out.importScripts = "loaded"; }' +
    '  catch (err) { out.importScripts = "error:" + err.message; }' +
    '  out.ws = await new Promise((resolve) => {' +
    '   const ws = new WebSocket(location.origin' +
    '    .replace(/^http/, "ws") + "/compat-ws");' +
    '   ws.onopen = () => { ws.close(); resolve("open"); };' +
    '   ws.onerror = () => resolve("error"); });' +
    '  postMessage(out);' +
    ' } catch (err) { postMessage({ error: String(err) }); } };',
    { 'content-type': 'text/javascript' });
}

/* The script a dedicated worker importScripts: its load is
 * recorded so a spec can judge the cookie set it carried. */
export function handleCompatImportedScript(req, res) {
  compatState.headers.push({
    path: '/compat-imported.js', method: req.method,
    origin: req.headers.origin ?? null,
    cookie: req.headers.cookie ?? null, storageAccess: null,
  });
  send(res, 200, 'self.__compatImported = true;',
    { 'content-type': 'text/javascript' });
}

/* A module worker statically importing another module, then
 * fetching: both loads and the fetch are recorded or reported,
 * so a spec can judge each cookie set. */
export function handleCompatModuleWorkerScript(req, res) {
  compatState.headers.push({
    path: '/compat-module-worker.js', method: req.method,
    origin: req.headers.origin ?? null,
    cookie: req.headers.cookie ?? null, storageAccess: null,
  });
  send(res, 200,
    'import "/compat-imported-module.js";' +
    'const res = await fetch(' +
    ' "/compat-headers?case=worker-module-fetch",' +
    ' { credentials: "include" });' +
    'const body = await res.json();' +
    'postMessage({ cookie: body.headers.cookie ?? null });',
    { 'content-type': 'text/javascript' });
}

export function handleCompatImportedModule(req, res) {
  compatState.headers.push({
    path: '/compat-imported-module.js', method: req.method,
    origin: req.headers.origin ?? null,
    cookie: req.headers.cookie ?? null, storageAccess: null,
  });
  send(res, 200, 'export const imported = true;',
    { 'content-type': 'text/javascript' });
}

/* A shared worker fetching on connect and reporting the cookie
 * set the server saw; its script load is recorded too. */
export function handleCompatSharedWorkerScript(req, res) {
  compatState.headers.push({
    path: '/compat-shared-worker.js', method: req.method,
    origin: req.headers.origin ?? null,
    cookie: req.headers.cookie ?? null, storageAccess: null,
  });
  send(res, 200,
    'onconnect = async (e) => {' +
    ' const port = e.ports[0]; port.start();' +
    ' try {' +
    '  const res = await fetch(' +
    '   "/compat-headers?case=worker-shared-fetch",' +
    '   { credentials: "include" });' +
    '  const body = await res.json();' +
    '  port.postMessage({ cookie: body.headers.cookie ?? null });' +
    ' } catch (err) { port.postMessage({ error: String(err) }); } };',
    { 'content-type': 'text/javascript' });
}

/* SameSite=None with and without Secure, from the server: a
 * browser refuses the first and keeps the second. */
export function handleCompatSetNoneCookies(res) {
  send(res, 200, JSON.stringify({ ok: true }), {
    'content-type': 'application/json',
    'set-cookie': [
      'c-srv-none=x; Path=/; SameSite=None',
      'c-srv-none-secure=x; Path=/; SameSite=None; Secure',
      'c-srv-lax=x; Path=/',
    ],
  });
}

/* Opener/popup pair: every message either side receives is
 * recorded with the origin and source identity it saw, and the
 * sends are page-script calls, so a spec drives the rewritten
 * postMessage route a site's own code takes. */
export function handleCompatOpenerPage(res) {
  send(res, 200, page('Compat Opener', '<h1>Compat Opener</h1>' +
    '<button id="open-popup">open-popup</button>' +
    '<script>' +
    'window.__msgs = [];' +
    'addEventListener("message", (e) => {' +
    ' window.__msgs.push({ data: e.data, origin: e.origin,' +
    '  sourceIsPopup: !!window.__popup && e.source === window.__popup,' +
    '  sourceIsSelf: e.source === window,' +
    '  sourceNull: e.source === null }); });' +
    'document.getElementById("open-popup").onclick = () => {' +
    ' window.__popup = window.open(window.__popupUrl);' +
    ' const p = window.__popup;' +
    ' window.__openState = { ret: !!p,' +
    '  openerIsSelf: !!p && p.opener === window,' +
    '  openerNull: !!p && p.opener === null,' +
    '  closed: p ? p.closed : null }; };' +
    'window.__sendPopup = (data, target) => {' +
    ' window.__popup.postMessage(data, target); };' +
    '</script>'));
}

export function handleCompatPopupPage(res) {
  send(res, 200, page('Compat Popup', '<h1>Compat Popup</h1>' +
    '<script>' +
    'window.__msgs = [];' +
    'addEventListener("message", (e) => {' +
    ' window.__msgs.push({ data: e.data, origin: e.origin,' +
    '  sourceIsOpener: !!window.opener && e.source === window.opener,' +
    '  sourceIsSelf: e.source === window,' +
    '  sourceNull: e.source === null }); });' +
    'window.__reply = (data, target) => {' +
    ' if (window.opener) window.opener.postMessage(data, target); };' +
    'window.__openerState = () => ({ has: !!window.opener,' +
    ' closed: window.opener ? window.opener.closed : null });' +
    '</script>'));
}

/* Sets one cookie of each SameSite kind, valued with the label
 * the spec passes, so a WebSocket handshake record shows whose
 * cookies were sent: the document site's or the destination's,
 * and which kinds crossed. c-default names no SameSite at all
 * (a default-Lax cookie, as c-httponly and c-secure also are);
 * c-lax names SameSite=Lax explicitly, so a spec can tell the
 * Lax-Allow-Unsafe set from the explicit-Lax set. */
export function handleCompatSetCookies(req, res, url) {
  const label = url.searchParams.get('label') || 'x';
  send(res, 200, JSON.stringify({ ok: true }), {
    'content-type': 'application/json',
    'set-cookie': [
      `c-default=${label}; Path=/`,
      `c-lax=${label}; Path=/; SameSite=Lax`,
      `c-strict=${label}; Path=/; SameSite=Strict`,
      `c-none=${label}; Path=/; SameSite=None; Secure`,
      `c-httponly=${label}; Path=/; HttpOnly`,
      `c-secure=${label}; Path=/; Secure`,
    ],
  });
}

export function handleCompatHeaders(req, res, url) {
  compatState.headers.push({
    path: url ? url.pathname + url.search : req.url,
    method: req.method,
    origin: req.headers.origin ?? null,
    cookie: req.headers.cookie ?? null,
    referer: req.headers.referer ?? null,
    secFetchSite: req.headers['sec-fetch-site'] ?? null,
    secFetchDest: req.headers['sec-fetch-dest'] ?? null,
    storageAccess: req.headers['sec-fetch-storage-access'] ?? null,
  });
  if ((url?.searchParams.get('case') || '').startsWith('script')) {
    send(res, 200, 'void 0;', { 'content-type': 'text/javascript' });
    return;
  }
  send(res, 200, JSON.stringify({ httpVersion: req.httpVersion, headers: req.headers }), {
    'content-type': 'application/json',
  });
}

/* Redirects to the address the spec names, so a credentials
 * judgement can be read at the hop it lands on. */
export function handleCompatRedirect(req, res, url) {
  send(res, 302, '', { location: url.searchParams.get('to') || '/compat-headers' });
}

export function handleCompatState(res) {
  send(res, 200, JSON.stringify(compatState), { 'content-type': 'application/json' });
}

export function handleCompatReset(res) {
  compatState.upgrades = [];
  compatState.wsHandshakes = [];
  compatState.wsCloses = [];
  compatState.sseHits = [];
  compatState.echoes = [];
  compatState.headers = [];
  if (sseResponse) {
    sseResponse.end();
    sseResponse = null;
  }
  send(res, 200, '{}', { 'content-type': 'application/json' });
}

export function handleCompatSse(req, res) {
  compatState.sseHits.push({
    lastEventId: req.headers['last-event-id'] ?? null,
    accept: req.headers.accept ?? null,
    cookie: req.headers.cookie ?? null,
    origin: req.headers.origin ?? null,
  });
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
  });
  if (compatState.sseHits.length === 1) {
    // End the first stream so the client reconnects; the retry
    // field keeps that reconnect prompt.
    res.end('retry: 100\nid: 12\ndata: first\n\n');
    return;
  }
  sseResponse = res;
  req.on('close', () => {
    if (sseResponse === res) sseResponse = null;
  });
  res.write('id: 13\ndata: second\n\n');
}

/*
 * Connections a document holds open: a page WebSocket, a
 * WebSocketStream where the browser has one, a dedicated and a
 * shared worker's WebSocket (relayed through the document), a
 * nested frame's WebSocket, an EventSource and a fetch stream,
 * each counted at the origin above (wsOpen / sseOpen /
 * streamOpen) so a spec can judge that closing the tab,
 * navigating away or removing the frame ends them here.
 * window.__hold names each one as it opens.
 */
export function handleCompatHoldPage(res) {
  send(res, 200, page('Compat Hold', '<h1>Compat Hold</h1>' +
    '<iframe id="hold-frame" src="/compat-hold-frame"></iframe>' +
    '<script>' +
    'window.__hold = {};' +
    'const wsUrl = new URL("/compat-ws", location.href).href' +
    '  .replace(/^http/, "ws");' +
    'const ws = new WebSocket(wsUrl);' +
    'ws.onopen = () => { window.__hold.ws = "open"; };' +
    'if (typeof WebSocketStream === "function") {' +
    '  const wss = new WebSocketStream(wsUrl);' +
    '  wss.opened.then(() => { window.__hold.wss = "open"; },' +
    '    () => { window.__hold.wss = "error"; });' +
    '} else window.__hold.wss = "absent";' +
    'const worker = new Worker("/compat-hold-worker.js");' +
    'worker.onmessage = (e) => { window.__hold.worker = e.data; };' +
    'worker.postMessage("open");' +
    'try {' +
    '  const shared = new SharedWorker("/compat-hold-worker.js", "hold");' +
    '  shared.port.onmessage = (e) => { window.__hold.shared = e.data; };' +
    '  shared.port.start();' +
    '  shared.port.postMessage("open");' +
    '} catch (err) { window.__hold.shared = "throw:" + err.name; }' +
    'const es = new EventSource("/compat-sse-hold");' +
    'es.onmessage = () => { window.__hold.sse = "open"; };' +
    'fetch("/compat-stream-hold").then(async (r) => {' +
    '  const reader = r.body.getReader();' +
    '  await reader.read();' +
    '  window.__hold.stream = "open";' +
    '  for (;;) { const { done } = await reader.read();' +
    '    if (done) break; }' +
    '}).catch(() => { window.__hold.stream = "error"; });' +
    'window.__removeFrame = () => {' +
    '  document.getElementById("hold-frame").remove(); };' +
    'window.__earlyClose = () => {' +
    '  window.__early = [];' +
    '  const early = new WebSocket(wsUrl);' +
    '  early.onopen = () => window.__early.push("open");' +
    '  early.onclose = (e) => window.__early.push("close:" + e.code);' +
    '  early.onerror = () => window.__early.push("error");' +
    '  try { early.close(1000, "early");' +
    '    window.__early.push("close() ok"); }' +
    '  catch (err) { window.__early.push("close() threw " + err.name); }' +
    '};' +
    '</script>'));
}

/* The nested frame of the hold page: one WebSocket of its own. */
export function handleCompatHoldFrame(res) {
  send(res, 200, page('Compat Hold Frame', '<h1>Frame</h1>' +
    '<script>' +
    'const ws = new WebSocket(new URL("/compat-ws", location.href).href' +
    '  .replace(/^http/, "ws"));' +
    'ws.onopen = () => { window.__holdFrame = "open"; };' +
    '</script>'));
}

/* A worker, dedicated or shared, holding one WebSocket open. */
export function handleCompatHoldWorkerScript(req, res) {
  send(res, 200,
    'let opened = false;' +
    'const open = (reply) => {' +
    '  if (opened) { reply("open"); return; }' +
    '  opened = true;' +
    '  const ws = new WebSocket(location.origin' +
    '    .replace(/^http/, "ws") + "/compat-ws");' +
    '  ws.onopen = () => reply("open");' +
    '  ws.onerror = () => reply("error");' +
    '};' +
    'if (typeof onconnect !== "undefined") {' +
    '  onconnect = (e) => {' +
    '    const port = e.ports[0];' +
    '    port.onmessage = () => open((v) => port.postMessage(v));' +
    '  };' +
    '} else {' +
    '  onmessage = () => open((v) => postMessage(v));' +
    '}',
    { 'content-type': 'text/javascript' });
}

/* An EventSource stream that stands until the client goes away. */
export function handleCompatSseHold(req, res) {
  compatState.sseOpen++;
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
  });
  res.write('data: hold\n\n');
  req.on('close', () => { compatState.sseOpen--; });
}

/* A fetch response body that stands until the client goes away. */
export function handleCompatStreamHold(req, res) {
  compatState.streamOpen++;
  res.writeHead(200, {
    'content-type': 'text/plain',
    'cache-control': 'no-store',
  });
  res.write('hold\n');
  req.on('close', () => { compatState.streamOpen--; });
}

export function handleCompatUpload(req, res) {
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
  });
  req.on('end', () => {
    send(res, 200, JSON.stringify({ size }), { 'content-type': 'application/json' });
  });
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function wsFrame(opcode, payload, compressed = false) {
  if (compressed) {
    payload = zlib.deflateRawSync(payload).subarray(0, -4);
  }
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([(compressed ? 0xc0 : 0x80) | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = (compressed ? 0xc0 : 0x80) | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = (compressed ? 0xc0 : 0x80) | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function wsCloseFrame(code, reason) {
  const reasonBytes = Buffer.from(reason, 'utf8');
  const payload = Buffer.alloc(2 + reasonBytes.length);
  payload.writeUInt16BE(code, 0);
  reasonBytes.copy(payload, 2);
  return wsFrame(0x8, payload);
}

/*
 * The fixture's upgrade listener. A WebSocket upgrade for
 * /compat-ws is served; any other upgrade (an h2c offer on a page
 * load, say) is recorded and refused, as a server with an upgrade
 * listener that does not speak that protocol refuses it.
 */
export function handleCompatUpgrade(req, socket, head) {
  // As on the plain path (server.mjs): an upgrade the fixture
  // cannot parse is a 400 for that socket, never the end of
  // the fixture.
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (url.pathname !== '/compat-ws' || upgrade !== 'websocket') {
    compatState.upgrades.push({ url: url.pathname, upgrade: req.headers.upgrade ?? null });
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const offered = String(req.headers['sec-websocket-protocol'] || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const selected = offered.includes('chat') ? 'chat' : null;
  const deflate = String(req.headers['sec-websocket-extensions'] || '')
    .includes('permessage-deflate');
  compatState.wsHandshakes.push({
    offered,
    selected,
    extensionsOffered: req.headers['sec-websocket-extensions'] ?? null,
    cookie: req.headers.cookie || null,
    origin: req.headers.origin || null,
    host: req.headers.host || null,
  });
  const accept = crypto
    .createHash('sha1')
    .update(String(req.headers['sec-websocket-key'] || '') + WS_GUID)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      (selected ? `Sec-WebSocket-Protocol: ${selected}\r\n` : '') +
      (deflate ? 'Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits=12\r\n' : '') +
      '\r\n'
  );
  socket.setNoDelay(true);
  compatState.wsOpen++;
  socket.on('close', () => { compatState.wsOpen--; });

  let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let fragments = [];
  let fragmentOpcode = null;
  let closeSent = false;

  function sendClose(code, reason) {
    if (closeSent) return;
    closeSent = true;
    socket.end(wsCloseFrame(code, reason));
  }

  function onMessage(opcode, payload) {
    if (opcode !== 0x1) {
      socket.write(wsFrame(0x1, Buffer.from(`got:${payload.length}`), deflate));
      return;
    }
    const text = payload.toString('utf8');
    if (text === 'close-me') {
      sendClose(4002, 'server-bye');
    } else {
      socket.write(wsFrame(0x1, Buffer.from(`echo:${text}`), deflate));
    }
  }

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const fin = (buffer[0] & 0x80) !== 0;
      const rsv1 = (buffer[0] & 0x40) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < offset + 2) return;
        length = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (buffer.length < offset + 8) return;
        length = Number(buffer.readBigUInt64BE(offset));
        offset += 8;
      }
      const maskLength = masked ? 4 : 0;
      if (buffer.length < offset + maskLength + length) return;
      const mask = masked ? buffer.subarray(offset, offset + 4) : null;
      offset += maskLength;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      }
      buffer = buffer.subarray(offset + length);
      let plain;
      try {
        plain = rsv1
          ? zlib.inflateRawSync(Buffer.concat([payload, Buffer.from([0, 0, 0xff, 0xff])]))
          : payload;
      } catch {
        // A frame that does not inflate closes this socket
        // as a protocol error, never the fixture.
        sendClose(1002, '');
        return;
      }
      if (opcode === 0x8) {
        const code = plain.length >= 2 ? plain.readUInt16BE(0) : null;
        const reason = plain.length > 2 ? plain.subarray(2).toString('utf8') : '';
        compatState.wsCloses.push({ code, reason });
        sendClose(code ?? 1000, reason);
        return;
      }
      if (opcode === 0x9) {
        socket.write(wsFrame(0x0a, plain));
        continue;
      }
      if (opcode === 0x0) {
        fragments.push(plain);
        if (fin) {
          onMessage(fragmentOpcode, Buffer.concat(fragments));
          fragments = [];
          fragmentOpcode = null;
        }
        continue;
      }
      if (!fin) {
        fragmentOpcode = opcode;
        fragments = [plain];
        continue;
      }
      onMessage(opcode, plain);
    }
  });
  socket.on('error', () => {});
}

/* Unicode and legacy-encoding compatibility (NEW-T33): download
 * names in their Unicode-path, raw Shift_JIS byte and filename*
 * forms, Shift_JIS pages with and without a declaration, and
 * accept-charset forms whose submitted bytes the echo records
 * exactly as they arrived. */
const SJIS_NIHONGO = Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]);

export function handleCompatUnicodePage(res) {
  send(res, 200, page('Unicode',
    '<a id="uni" href="/%E6%97%A5%E6%9C%AC%E8%AA%9E.txt">uni</a>' +
    '<a id="sjisname" href="/compat-sjis-name">sjisname</a>' +
    '<a id="star" href="/compat-star-name">star</a>' +
    '<a id="uni-dl" href="/%E6%97%A5%E6%9C%AC%E8%AA%9E.txt" download>uni-dl</a>' +
    '<a id="sjis-dl" href="/compat-sjis-name" download>sjis-dl</a>' +
    '<form id="getform" method="get" action="/compat-echo" ' +
    'accept-charset="Shift_JIS"><input name="q" value="日本語">' +
    '<button id="getbtn" type="submit">get</button></form>' +
    '<form id="postform" method="post" action="/compat-echo" ' +
    'accept-charset="Shift_JIS"><input name="q" value="日本語">' +
    '<button id="postbtn" type="submit">post</button></form>'));
}

export function handleCompatUnicodeFile(res) {
  send(res, 200, 'hi', {
    'content-type': 'text/plain',
    'content-disposition': 'attachment',
  });
}

export function handleCompatSjisName(res) {
  const name = Buffer.concat([SJIS_NIHONGO, Buffer.from('.txt')])
    .toString('latin1');
  send(res, 200, 'hi', {
    'content-type': 'text/plain',
    'content-disposition': `attachment; filename="${name}"`,
  });
}

export function handleCompatStarName(res) {
  send(res, 200, 'hi', {
    'content-type': 'text/plain',
    'content-disposition':
      `attachment; filename*=UTF-8''${encodeURIComponent('日本語.txt')}`,
  });
}

export function handleCompatSjisPage(res, declaration) {
  const head = declaration === 'meta'
    ? '<meta charset="shift_jis">' : '';
  const body = Buffer.concat([
    Buffer.from(`<html><head>${head}<title>sjis</title></head>` +
      '<body><p id="t">'),
    SJIS_NIHONGO,
    Buffer.from('</p></body></html>'),
  ]);
  res.writeHead(200, {
    'content-type': declaration === 'header'
      ? 'text/html; charset=shift_jis' : 'text/html',
  });
  res.end(body);
}

export function handleCompatEcho(req, res) {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    compatState.echoes.push({
      method: req.method,
      rawUrl: req.url,
      cookie: req.headers.cookie ?? null,
      origin: req.headers.origin ?? null,
      body: Buffer.concat(chunks).toString('latin1'),
    });
    send(res, 200, page('Echo', '<h1>Echo</h1>'));
  });
}
