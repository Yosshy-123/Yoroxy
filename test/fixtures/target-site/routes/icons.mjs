/* Pages that serve tab icons and titles of chosen size and shape. */
import { RED_PNG, page, send } from '../http-helpers.mjs';

/*
 * The size a spec may ask for is bounded at twice the largest
 * request any spec makes (a 4 MiB icon, a 1,000,000-character
 * title): the bound exists so a mistyped or hostile size cannot
 * make the fixture allocate without limit (or throw inside
 * Buffer.alloc / String.repeat and take the fixture down), not
 * to second-guess the specs - a spec that needs more raises the
 * bound here deliberately, in the same change.
 */
const MAX_ICON_BYTES = 8 * 1024 * 1024;
const MAX_TITLE_CHARS = 2_000_000;

function sizeParam(params, max) {
  const raw = params.get('bytes');
  if (raw === null) return 0;
  if (!/^\d+$/.test(raw) || Number(raw) > max) return null;
  return Number(raw);
}

/* SEC-T8: an icon of exactly `bytes` bytes, with or without a declared length. */
export function handleIconSized(res, params) {
  const bytes = sizeParam(params, MAX_ICON_BYTES);
  if (bytes === null) return send(res, 400, page('Bad size', '<h1>Bad size</h1>'));
  // A real PNG followed by padding (decoders ignore what follows the image), so a
  // browser can still draw it when it is within the limit.
  const body = Buffer.concat([RED_PNG, Buffer.alloc(Math.max(0, bytes - RED_PNG.length))]).subarray(0, bytes);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/png');
  if (params.get('mode') === 'chunked') {
    // No Content-Length: the client can only find out the size by reading.
    const CHUNK = 16 * 1024;
    let sent = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      res.write(body.subarray(sent, sent + CHUNK));
      sent += CHUNK;
      if (sent >= bytes) {
        clearInterval(timer);
        res.end();
      }
    }, 1);
    res.on('close', () => clearInterval(timer));
  } else {
    res.setHeader('Content-Length', String(bytes));
    res.end(body);
  }
}

export function handleFaviconPage(res, params) {
  const bytes = sizeParam(params, MAX_ICON_BYTES);
  if (bytes === null) return send(res, 400, page('Bad size', '<h1>Bad size</h1>'));
  const query = `bytes=${bytes}&mode=${params.get('mode') === 'chunked' ? 'chunked' : 'length'}`;
  send(res, 200, page('Favicon Page', '<h1>Favicon Page</h1>', `<link rel="icon" href="/icon-sized?${query}">`));
}

/* NEW-T84: a page whose declared icon is the header echo, so
 * the shell's favicon fetch is recorded with the headers it
 * carried; the page sets a Strict cookie for it to carry. */
export function handleFaviconHeadersPage(res) {
  send(res, 200, page('Favicon Headers Page',
    '<h1>Favicon Headers Page</h1>',
    '<link rel="icon" type="image/png" sizes="32x32" ' +
    'href="/compat-headers?case=favicon84">'),
  { 'set-cookie': 'c-strict=fav84; Path=/; SameSite=Strict' });
}

/* TAB-T2: a document.title of `bytes` characters. */
export function handleTitlePage(res, params) {
  const bytes = sizeParam(params, MAX_TITLE_CHARS);
  if (bytes === null) return send(res, 400, page('Bad size', '<h1>Bad size</h1>'));
  send(res, 200, page('Title Page (pending)', `<h1>Title Page</h1><script>document.title = 'T'.repeat(${bytes});</script>`));
}
