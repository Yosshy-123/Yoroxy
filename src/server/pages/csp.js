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
 *   - worker-src for this origin, on pages that register the service
 *     worker; script-src (hashes only) would otherwise also govern
 *     the worker script. Pages that never register one get
 *     worker-src 'none'.
 * connect-src is this origin on every page: the WebAssembly modules
 * are fetched from this origin like everything else.
 * style-src is this origin only: no page uses inline <style> or
 * style="..." markup (styles set from script go through the CSSOM,
 * which the CSP does not govern).
 *
 * "This origin" is spelled 'self' plus, when the caller knows it, the
 * explicit origin the page was requested from (selfOrigin). The
 * explicit spelling is not redundant: the shell document the launcher
 * writes into an about:blank window inherits this policy, and in
 * Firefox that document does not match its own origin against 'self'
 * - its frames and styles are refused - while the explicit origin
 * matches. It grants nothing 'self' would not: it names the very
 * origin the response was requested from.
 *
 * buildCsp returns { header, meta }: the header policy carries
 * frame-ancestors (who may embed the page), which a <meta> policy
 * ignores, so the meta copy omits it and is otherwise identical.
 */

/**
 * The policy for a page whose scripts have the given hashes.
 *   sandboxedUi     the interface page: postMessage only, no network
 *   wasm            compiles WebAssembly
 *   worker          registers the service worker
 *   frames          embeds same-origin frames (the shell's tabs)
 *   frameAncestors  "'none'" or "'self'": who may embed this page
 *   selfOrigin      the explicit origin spelling to add next to 'self',
 *                   or null to leave 'self' alone
 */
export function buildCsp(hashes, {
  sandboxedUi = false,
  wasm = false,
  worker = false,
  frames = false,
  frameAncestors = "'none'",
  selfOrigin = null,
} = {}) {
  // selfOrigin is interpolated into the policy text, so its shape is
  // asserted here rather than trusted: exactly one http(s) origin, as
  // request-guard.js spells it (lower-case host, bracketed IPv6, a
  // port only when it is not the scheme's default). Anything else is
  // a caller bug, and failing the page build beats emitting a policy
  // with text a request header chose.
  if (selfOrigin !== null &&
      !/^https?:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)(?::\d{1,5})?$/.test(selfOrigin)) {
    throw new TypeError(`selfOrigin is not a spelled origin: ${JSON.stringify(selfOrigin)}`);
  }
  const hashList = hashes.map((h) => `'${h}'`).join(' ');
  const self = selfOrigin ? `'self' ${selfOrigin}` : "'self'";
  const ancestors = frameAncestors === "'self'" ? self : frameAncestors;
  if (sandboxedUi) {
    // The interface talks to its parent with postMessage only: no
    // network, no frames, no forms. Tab icons arrive as blob:/data: URLs.
    const directives = [
      "default-src 'none'",
      'script-src ' + (hashes.length ? hashList : "'none'"),
      `style-src ${self}`,
      'img-src blob: data:',
      "connect-src 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ];
    return {
      header: [...directives, `frame-ancestors ${ancestors}`].join('; '),
      meta: directives.join('; '),
    };
  }
  const scriptSrc =
    'script-src ' +
    (hashes.length ? hashList + (wasm ? " 'wasm-unsafe-eval'" : '') : "'none'");
  const directives = [
    `default-src ${self}`,
    scriptSrc,
    `style-src ${self}`,
    `img-src ${self} data: blob:`,
    `connect-src ${self}`,
    frames ? `frame-src ${self}` : "frame-src 'none'",
    worker ? `worker-src ${self}` : "worker-src 'none'",
    "object-src 'none'",
    `base-uri ${self}`,
    `form-action ${self}`,
  ];
  return {
    header: [...directives, `frame-ancestors ${ancestors}`].join('; '),
    meta: directives.join('; '),
  };
}
