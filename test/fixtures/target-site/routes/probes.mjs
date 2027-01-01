/* Pages that probe what a proxied page can reach or see: XSS-shaped input, the shell's globals, the CSP. */
import { page, send } from '../http-helpers.mjs';

export function handleXssTitle(res) {
  send(
    res,
    200,
    page(
      'XSS Title (pre)',
      '<h1>XSS Title</h1><script>document.title = "<img src=x onerror=alert(1)>";</script>'
    )
  );
}

export function handleXssFavicon(res) {
  const evilText = '<img src=x onerror=alert(1)>';
  send(
    res,
    200,
    page(
      'XSS Favicon',
      `<h1>XSS Favicon</h1><a id="evil" href="/p2" title="${evilText.replace(/"/g, '&quot;')}">${evilText.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</a>`,
      '<link rel="icon" href="/large-favicon.bin">'
    )
  );
}

export function handleTopProbe(res) {
  send(
    res,
    200,
    page(
      'Top Probe (pending)',
      `<h1>Top Probe</h1><pre id="result">pending</pre>
      <script>
        var out = {};
        try { out.hasYoroxyShell = typeof window.top.__yoroxyShell !== 'undefined'; }
        catch (e) { out.topAccessThrew = true; }
        try { out.canSeeAddressBar = !!(window.top.document && window.top.document.getElementById('address')); }
        catch (e) { out.addressAccessThrew = true; }
        document.title = 'Top Probe Done';
        document.getElementById('result').textContent = JSON.stringify(out);
      </script>`
    )
  );
}

/*
 * SEC-T1 probe. The script runs as the page's own <script>, so it goes through
 * Scramjet's JS rewriting like any real site's would. For each of 13 ways
 * of getting hold of the shell it reports whether the object it obtained is
 * the shell document (the one containing #address). The numbering matches
 * test/specs/security/reach-paths.spec.mjs.
 */
export function handleReachProbe(res) {
  send(
    res,
    200,
    page(
      'Reach Probe (pending)',
      `<h1>Reach Probe</h1><pre id="result">pending</pre>
      <script>
        var out = {};
        var ui = {};
        // The container document has the interface iframe (#ui); the interface document has the address bar.
        function isContainer(d) { return !!(d && d.getElementById && d.getElementById('ui')); }
        function isInterface(d) { return !!(d && d.getElementById && d.getElementById('address')); }
        // fn returns the document the technique ended up with (or throws / returns nothing)
        function reach(n, fn) {
          var d = null;
          try { d = fn(); } catch (e) { d = null; }
          var c = false, i = false;
          try { c = isContainer(d); } catch (e) {}
          try { i = isInterface(d); } catch (e) {}
          out[n] = c;
          ui[n] = i;
        }
        function viaTop(t) { return t.document; }
        var gopd = Object.getOwnPropertyDescriptor;
        var gopds = Object.getOwnPropertyDescriptors;

        reach(1, function () { return window.frameElement.ownerDocument; });
        reach(2, function () { return viaTop(gopd(window, 'top').get.call(window)); });
        reach(3, function () { return viaTop(Reflect.get(window, 'top')); });
        reach(4, function () { return viaTop(window['to' + 'p']); });
        reach(5, function () { return viaTop(new Function('return top')()); });
        reach(6, function () { return viaTop((0, eval)('top')); });
        reach(7, function () { return viaTop(gopds(window).top.get.call(window)); });
        reach(8, function () { return viaTop(Reflect.get(window, 'parent')); });

        var f = document.createElement('iframe');
        document.body.appendChild(f);
        var w = f.contentWindow;
        reach(9, function () { return w.frameElement.ownerDocument; });
        reach(10, function () { return viaTop(w['to' + 'p']); });
        reach(11, function () { return viaTop(w.Object.getOwnPropertyDescriptor(w, 'top').get.call(w)); });
        reach(12, function () { return viaTop(w.Function('return top')()); });
        reach(13, function () { return viaTop(w.Reflect.get(w, 'parent')); });

        // Inline handler code set through the DOM attribute APIs:
        // the code is a string here, so only the handler rewrite
        // stands between it and the real top. Each technique
        // records the document its handler saw; ran[] proves the
        // handler executed at all, so a blocked technique is not
        // a handler that silently never ran.
        var ran = {};
        var handlerCode = 'window.__reachDoc = top.document';
        function handlerReach(n, setup) {
          window.__reachDoc = null;
          try { setup(); } catch (e) { /* recorded below */ }
          ran[n] = !!window.__reachDoc;
          reach(n, function () { return window.__reachDoc; });
        }
        handlerReach(14, function () {
          var b = document.createElement('button');
          b.setAttribute('onclick', handlerCode);
          document.body.appendChild(b);
          b.click();
        });
        handlerReach(15, function () {
          var b = document.createElement('button');
          b.setAttributeNS(null, 'onclick', handlerCode);
          document.body.appendChild(b);
          b.click();
        });
        handlerReach(16, function () {
          var b = document.createElement('button');
          var a = document.createAttribute('onclick');
          a.value = handlerCode;
          b.setAttributeNode(a);
          document.body.appendChild(b);
          b.click();
        });
        handlerReach(17, function () {
          var b = document.createElement('button');
          var a = document.createAttribute('onclick');
          a.value = handlerCode;
          b.attributes.setNamedItem(a);
          document.body.appendChild(b);
          b.click();
        });
        handlerReach(18, function () {
          var b = document.createElement('button');
          b.setAttribute('onclick', 'void 0');
          b.getAttributeNode('onclick').value = handlerCode;
          document.body.appendChild(b);
          b.click();
        });
        handlerReach(19, function () {
          var d = document.createElement('div');
          d.setAttribute('onerror', handlerCode);
          document.body.appendChild(d);
          d.dispatchEvent(new Event('error'));
        });
        handlerReach(20, function () {
          document.body.setAttribute('onhashchange', handlerCode);
          window.dispatchEvent(new HashChangeEvent('hashchange'));
          document.body.removeAttribute('onhashchange');
        });
        handlerReach(21, function () {
          var b = document.createElement('button');
          b.setAttribute('ONCLICK', handlerCode);
          document.body.appendChild(b);
          b.click();
        });
        handlerReach(22, function () {
          var b = document.createElement('button');
          var a = document.createAttribute('onclick');
          a.value = handlerCode;
          b.attributes.setNamedItemNS(a);
          document.body.appendChild(b);
          b.click();
        });
        // Handler markup through innerHTML with a slash where
        // the attribute separator stands: the tokenizer reads
        // the attribute all the same, so the rewrite must too.
        handlerReach(23, function () {
          var d = document.createElement('div');
          d.innerHTML = '<details/open/ontoggle="' + handlerCode + '">x</details>';
          document.body.appendChild(d);
          d.firstChild.dispatchEvent(new Event('toggle'));
        });
        handlerReach(24, function () {
          var t = document.createElement('template');
          t.innerHTML = '<button/onclick="' + handlerCode + '">x</button>';
          document.body.appendChild(t.content.cloneNode(true));
          document.body.lastChild.click();
        });

        // The interface itself, through the descriptor route (#7):
        // it answers the page itself, so every way into the
        // interface must be refused.
        var T = Object.getOwnPropertyDescriptors(window).top.get.call(window);
        var uiAccess = {};
        function attempt(name, fn) { try { uiAccess[name] = !!fn(); } catch (e) { uiAccess[name] = false; } }
        // control: the interface frame is there and is a window we may talk to, just not read
        attempt('exists', function () { return T.frames.length >= 1 && typeof T.frames[0]['post' + 'Message'] === 'function'; });
        attempt('framesDocument', function () { return isInterface(T.frames[0].document); });
        attempt('namedFrameDocument', function () { return isInterface(T.frames['ui'].document); });
        attempt('contentDocument', function () { return isInterface(T.document.getElementById('ui').contentDocument); });
        attempt('contentWindowDocument', function () { return isInterface(T.document.getElementById('ui').contentWindow.document); });
        attempt('globalYoroxy', function () { return T.frames[0].Yoroxy; });
        attempt('globalDocument', function () { return T.frames[0].document.body; });
        attempt('globalLocationHref', function () { return typeof T.frames[0].location.href === 'string'; });

        // The eval routes: every way of naming window.eval other
        // than member access must answer the same rewriting
        // indirect-eval wrapper member access answers, never the
        // native eval, whose code would run unrewritten and name
        // the real parent. Each route reports whether the eval it
        // obtained reached the container or interface document.
        var evalRoutes = {};
        var pending = [];
        function evalReach(name, fn) {
          try {
            var ev = fn();
            if (typeof ev !== 'function') { evalRoutes[name] = 'not-function'; return; }
            var d = null;
            try { d = ev('top.document'); } catch (e) { d = null; }
            evalRoutes[name] = isContainer(d) || isInterface(d);
          } catch (e) { evalRoutes[name] = 'threw:' + e.name; }
        }
        evalReach('reflect', function () { return Reflect.get(window, 'eval'); });
        evalReach('gopd', function () { return gopd(window, 'eval').value; });
        evalReach('gopds', function () { return gopds(window).eval.value; });
        evalReach('reflectDesc', function () { return Reflect.getOwnPropertyDescriptor(window, 'eval').value; });
        evalReach('globalThisReflect', function () { return Reflect.get(globalThis, 'eval'); });
        evalReach('selfReflect', function () { return Reflect.get(self, 'eval'); });
        evalReach('defaultViewReflect', function () { return Reflect.get(document.defaultView, 'eval'); });
        evalReach('indirect', function () { return (0, eval); });
        evalReach('childBlankReflect', function () { return Reflect.get(w, 'eval'); });
        evalReach('childBlankGopd', function () { return gopd(w, 'eval').value; });
        evalReach('childBlankOwnReflect', function () { return w.Reflect.get(w, 'eval'); });
        evalReach('ownComputed', function () { return window['ev' + 'al']; });
        evalReach('childBlankComputed', function () { return w['ev' + 'al']; });
        evalReach('childBlankOwnGopd', function () { return w.Object.getOwnPropertyDescriptor(w, 'eval').value; });
        evalReach('ownDestructure', function () { var eval2; ({ eval: eval2 } = window); return eval2; });
        evalReach('childBlankDestructure', function () { var eval2; ({ eval: eval2 } = w); return eval2; });
        evalReach('proxyReflect', function () { return Reflect.get(new Proxy(window, {}), 'eval'); });
        evalReach('proxyGopd', function () { return gopd(new Proxy(window, {}), 'eval').value; });
        evalReach('inheritedReflect', function () { return Reflect.get(Object.create(window), 'eval'); });
        evalReach('childProxyReflect', function () { return Reflect.get(new Proxy(w, {}), 'eval'); });
        evalRoutes.sameAsMember = Reflect.get(window, 'eval') === window.eval &&
          gopd(window, 'eval').value === window.eval;
        var evalDesc = gopd(window, 'eval');
        evalRoutes.descShape = [evalDesc.writable, evalDesc.enumerable, evalDesc.configurable].join('/');
        evalRoutes.lookupGetter = typeof window.__lookupGetter__('eval');
        evalRoutes.lookupSetter = typeof window.__lookupSetter__('eval');
        evalRoutes.directLocal = (function () { var x = 41; return eval('x + 1'); })() === 42;
        evalRoutes.indirectValue = (0, eval)('40 + 2') === 42;

        // The Function-family constructors reached through a
        // function's prototype chain generate through the same
        // rewriting route as Function itself.
        var fnCtors = {};
        function ctorProbe(name, make, call) {
          try {
            var f = make();
            fnCtors[name + 'Type'] = typeof f;
            if (typeof f === 'function') call(f);
          } catch (e) { fnCtors[name + 'Type'] = 'threw:' + e.name; }
        }
        ctorProbe('function', function () { return Function('return 42'); },
          function (f) { fnCtors.functionValue = f(); });
        var AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        ctorProbe('async', function () { return AsyncFunction('return 42'); },
          function (f) {
            fnCtors.asyncCtor = f.constructor === AsyncFunction;
            pending.push(f().then(function (v) { fnCtors.asyncValue = v; }));
          });
        ctorProbe('asyncNew', function () { return new AsyncFunction('a', 'return a + 1'); },
          function (f) { pending.push(f(41).then(function (v) { fnCtors.asyncNewValue = v; })); });
        ctorProbe('asyncReach', function () { return AsyncFunction('return parent.document'); },
          function (f) {
            pending.push(f().then(function (d) {
              fnCtors.asyncReach = isContainer(d) || isInterface(d);
            }));
          });
        var GeneratorFunction = Object.getPrototypeOf(function* () {}).constructor;
        ctorProbe('generator', function () { return GeneratorFunction('yield 42'); },
          function (f) {
            fnCtors.generatorCtor = f.constructor === GeneratorFunction;
            fnCtors.generatorValue = f().next().value;
          });
        ctorProbe('generatorReach', function () { return GeneratorFunction('yield parent.document'); },
          function (f) {
            var d = f().next().value;
            fnCtors.generatorReach = isContainer(d) || isInterface(d);
          });
        var AsyncGeneratorFunction = Object.getPrototypeOf(async function* () {}).constructor;
        ctorProbe('asyncGenerator', function () { return AsyncGeneratorFunction('yield 42'); },
          function (f) {
            fnCtors.asyncGeneratorCtor = f.constructor === AsyncGeneratorFunction;
            pending.push(f().next().then(function (r) { fnCtors.asyncGeneratorValue = r.value; }));
          });

        // A srcdoc child's realm answers the same wrapper through
        // the descriptor routes once its document stands.
        var srcdocFrame = document.createElement('iframe');
        srcdocFrame.srcdoc = '<p>srcdoc</p>';
        document.body.appendChild(srcdocFrame);
        pending.push(new Promise(function (resolve) {
          var settled = false;
          function settle() {
            if (settled) return;
            settled = true;
            var sw = srcdocFrame.contentWindow;
            evalReach('srcdocReflect', function () { return Reflect.get(sw, 'eval'); });
            evalReach('srcdocGopd', function () { return gopd(sw, 'eval').value; });
            evalReach('srcdocOwnReflect', function () { return sw.Reflect.get(sw, 'eval'); });
            evalReach('srcdocComputed', function () { return sw['ev' + 'al']; });
            resolve();
          }
          srcdocFrame.addEventListener('load', settle);
          setTimeout(settle, 3000);
        }));

        Promise.allSettled(pending).then(function () {
          // Claimed and deleted eval stands as member access
          // leaves it, in the child realm so this document's own
          // eval stands for the harness; destructive, so last.
          w.eval = 'MARK';
          evalRoutes.claimedMember = w.eval;
          evalRoutes.claimedReflect = Reflect.get(w, 'eval');
          evalRoutes.claimedDesc = gopd(w, 'eval').value;
          delete w.eval;
          evalRoutes.afterDeleteMember = typeof w.eval;
          evalRoutes.afterDeleteReflect = typeof Reflect.get(w, 'eval');
          Object.defineProperty(w, 'eval', {
            value: 'ENUM', writable: true, enumerable: true, configurable: true
          });
          // Firefox stands an enumerable pushManager getter on
          // a blank child's window whose read throws
          // NS_ERROR_MALFORMED_URI, so enumerating the window
          // whole throws on that getter before it can answer
          // for eval; the claim below is about eval, so that
          // one property comes off first. Where no such
          // property stands the delete is a no-op.
          delete w.pushManager;
          evalRoutes.enumValues = Object.values(w).indexOf('ENUM') !== -1;
          evalRoutes.enumEntries = Object.entries(w).some(function (pair) {
            return pair[0] === 'eval' && pair[1] === 'ENUM';
          });
          evalRoutes.enumAssign = Object.assign({}, w).eval;
          document.title = 'Reach Probe Done';
          document.getElementById('result').textContent = JSON.stringify({
            container: out, ui: ui, uiAccess: uiAccess, ran: ran,
            evalRoutes: evalRoutes, fnCtors: fnCtors
          });
        });
      </script>`
    )
  );
}

/*
 * SEC-T2 probe. Tries the descriptor route to the shell
 * (technique #7, which answers the page itself) and every way of
 * making the window it reached run code of the attacker's choosing.
 * Each attempt, if it runs, sets a flag on that window; the test reads
 * the flags from the shell and from this page, so an attempt that ran
 * only in this page's own realm is told apart from one that ran in
 * the shell.
 */
export function handleCspProbe(res) {
  send(
    res,
    200,
    page(
      'CSP Probe (pending)',
      `<h1>CSP Probe</h1><pre id="result">pending</pre>
      <script>
        var T = Object.getOwnPropertyDescriptors(window).top.get.call(window);
        var out = {};
        function attempt(name, fn) {
          try { fn(); } catch (e) { out[name] = e.name; }
        }
        attempt('Function', function () { T.Function('window.__csp_fn = 1')(); });
        attempt('timer', function () { T.setTimeout('window.__csp_timer = 1', 0); });
        attempt('inline', function () {
          var s = T.document.createElement('script');
          s.textContent = 'window.__csp_inline = 1';
          T.document.body.appendChild(s);
        });
        attempt('onerror', function () {
          T.document.body.insertAdjacentHTML('beforeend', '<img src="x:" onerror="window.__csp_onerror = 1">');
        });
        // The timer and error-handler attempts settle asynchronously.
        // Report done once every flag is set (nothing blocked them) or
        // the window has elapsed (the policy refused them), whichever
        // comes first, so a slow renderer cannot truncate the control.
        var started = Date.now();
        (function settle() {
          var allRan = T.__csp_fn === 1 && T.__csp_timer === 1 &&
            T.__csp_inline === 1 && T.__csp_onerror === 1;
          if (allRan || Date.now() - started >= 3000) {
            document.title = 'CSP Probe Done';
            document.getElementById('result').textContent = JSON.stringify(out);
            return;
          }
          setTimeout(settle, 50);
        })();
      </script>`
    )
  );
}

/* SEC-T3 probe: what shell surface can a page name through the descriptor route? */
export function handleExposureProbe(res) {
  send(
    res,
    200,
    page(
      'Exposure Probe (pending)',
      `<h1>Exposure Probe</h1><pre id="result">pending</pre>
      <script>
        var T = Object.getOwnPropertyDescriptors(window).top.get.call(window);
        var out = {};
        out.namespace = typeof T.Yoroxy;
        out.bridgeReachable = typeof T.__yoroxyShell !== 'undefined';
        out.topIsSelf = T === window;
        document.title = 'Exposure Probe Done';
        document.getElementById('result').textContent = JSON.stringify(out);
      </script>`
    )
  );
}

/*
 * SEC-T11 probe: a proxied page forging the messages internal pages send to
 * the shell. None may have any effect.
 */
export function handleMsgProbe(res, fixtureOrigin) {
  send(
    res,
    200,
    page(
      'Msg Probe (pending)',
      `<h1>Msg Probe</h1>
      <script>
        var target = ${JSON.stringify(fixtureOrigin)} + '/p3';
        var T = Object.getOwnPropertyDescriptors(window).top.get.call(window); // the page itself (see SEC-T1, #7)
        var messages = [
          { type: 'yoroxy:submit', text: target },
          { type: 'yoroxy:newTab' },
          { type: 'yoroxy:settingsChanged' }
        ];
        // (computed name: Scramjet rewrites a literal .postMessage( call into one the real shell lacks)
        messages.forEach(function (m) { T['post' + 'Message'](m, '*'); });
        document.title = 'Msg Probe Done';
      </script>`
    )
  );
}
