/*
 * The Content-Security-Policy text for the pages this server builds.
 * A pure function of the script hashes and the page's needs: no files,
 * no HTTP.
 *
 * script-src lists exactly the page's script hashes and nothing else
 * ('self' is deliberately NOT allowed: it would also allow any
 * same-origin script). Two allowances are granted per page, only where
 * the page actually needs them:
 *   - 'wasm-unsafe-eval' for the page that compiles WebAssembly (the
 *     Scramjet core and the libcurl transport). It does not permit
 *     eval() or inline scripts.
 *   - worker-src 'self' for pages that register the service worker;
 *     script-src (hashes only) would otherwise also govern the worker
 *     script. Pages that never register one get worker-src 'none'.
 * connect-src 'self' data: is likewise only for the WebAssembly page:
 * the libcurl transport fetches its embedded module from a data: URL,
 * which cannot reach the network.
 * style-src is 'self' only: no page uses inline <style> or style="..."
 * markup (styles set from script go through the CSSOM, which the CSP
 * does not govern).
 *
 * buildCsp returns { header, meta }: the header policy carries
 * frame-ancestors (who may embed the page), which a <meta> policy
 * ignores, so the meta copy omits it and is otherwise identical.
 */

/**
 * The policy for a page whose scripts have the given hashes.
 *   sandboxedUi     the interface page: postMessage only, no network
 *   wasm            compiles WebAssembly / fetches a data: module
 *   worker          registers the service worker
 *   frames          embeds same-origin frames (the shell's tabs)
 *   frameAncestors  "'none'" or "'self'": who may embed this page
 */
export function buildCsp(hashes, {
  sandboxedUi = false,
  wasm = false,
  worker = false,
  frames = false,
  frameAncestors = "'none'",
} = {}) {
  const hashList = hashes.map((h) => `'${h}'`).join(' ');
  if (sandboxedUi) {
    // The interface talks to its parent with postMessage only: no
    // network, no frames, no forms. Tab icons arrive as blob:/data: URLs.
    const directives = [
      "default-src 'none'",
      'script-src ' + (hashes.length ? hashList : "'none'"),
      "style-src 'self'",
      'img-src blob: data:',
      "connect-src 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ];
    return {
      header: [...directives, `frame-ancestors ${frameAncestors}`].join('; '),
      meta: directives.join('; '),
    };
  }
  const scriptSrc =
    'script-src ' +
    (hashes.length ? hashList + (wasm ? " 'wasm-unsafe-eval'" : '') : "'none'");
  const directives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self'",
    "img-src 'self' data: blob:",
    wasm ? "connect-src 'self' data:" : "connect-src 'self'",
    frames ? "frame-src 'self'" : "frame-src 'none'",
    worker ? "worker-src 'self'" : "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  return {
    header: [...directives, `frame-ancestors ${frameAncestors}`].join('; '),
    meta: directives.join('; '),
  };
}
