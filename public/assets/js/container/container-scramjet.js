/*
 * The shell's side of the Scramjet controller. The controller itself lives
 * in a hidden real document (internal/controller-host.html) inside the
 * shell, because the shell may run in an about:blank window, which has no
 * service-worker client for the controller to talk through.
 *
 *   Y.containerScramjet.create({ getShell, onHostLost? }) -> {
 *     registerSW(): Promise<void>      register the worker only; no host
 *                                      document is created
 *     ensure(): Promise<void>          host loaded, worker registered,
 *                                      controller ready
 *     navigate(tab, url, isValid): Promise
 *                                      load a real URL into the tab,
 *                                      unless isValid() has gone false
 *                                      by the time the load would start
 *     ensureFrame(tab): string|null    the tab frame's proxied-URL prefix,
 *                                      synchronously when possible (a POST
 *                                      form target cannot wait)
 *     fetchProxied(path, signal): Promise|null
 *                                      fetch a proxied address from the
 *                                      host document, which the worker
 *                                      controls (this document may not
 *                                      be controlled); null when no host
 *                                      can take it
 *     reconnect(): Promise<void>       discard the current host and
 *                                      build a fresh controller (the
 *                                      transport connection is gone:
 *                                      an idle timeout, a network
 *                                      change); pages already open keep
 *                                      showing and need a reload to use
 *                                      the new controller, whose cookie
 *                                      jar and interacted origins are
 *                                      the discarded host's, handed
 *                                      over below
 *     snapshotSession(tab)             the tab's session-storage
 *                                      entries, for a duplicate, a
 *                                      window.open child or a reopen
 *     adoptSession(tab, prefix)        write the tab's pending copied
 *                                      entries, or move its entries
 *                                      from its old frame prefix, into
 *                                      the namespace `prefix` names
 *     forgetSession(tab)               delete the tab's session-storage
 *                                      entries (its element is being
 *                                      released back to the pool)
 *     connectionState(): string        'ready' when a controller has
 *                                      started, 'none' otherwise
 *     deleteCookies(host): Promise<number>
 *                                      delete the host's cookies (or
 *                                      every site's, with no host),
 *                                      starting the controller first
 *                                      when none has started, so the
 *                                      deletion propagates to open
 *                                      pages and other shell windows
 *                                      either way
 *   }
 *
 * One budget governs a controller start, wherever it is spent: loading the
 * host document, registering the worker, checking the wasm modules and
 * starting the controller all draw on CONTROLLER_TIMEOUT_MS, and the host
 * is handed what remains of it, so no stage can hang past the caller's
 * deadline. A host that fails - its document did not load, or the start
 * inside it failed or timed out and poisoned it - is discarded wholesale
 * and, while attempts and budget remain, the same call starts over on a
 * fresh host within the same deadline instead of reporting the failure
 * and leaving the retry to the next call. onHostLost, when given, is
 * called when a host whose controller had started is discarded: pages
 * already loaded through it are stranded on a controller that no longer
 * exists, which the shell has to tell the user about.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* The whole controller start, host document load included. The tab
   * manager's navigation chain timeout derives from this value. */
  var CONTROLLER_TIMEOUT_MS = 15000;
  /* The host document alone may not spend the whole budget: some of it
   * must remain for the controller start behind it. */
  var HOST_LOAD_TIMEOUT_MS = 10000;
  /* The host is given the budget minus this margin, so it can fail (and
   * poison itself) before the shell's own deadline discards it. */
  var HOST_BUDGET_MARGIN_MS = 1000;
  /* How many hosts one call may go through when the host it waited on is
   * discarded under it. The deadline bounds the total either way. */
  var MAX_HOST_ATTEMPTS = 3;
  /*
   * No powerful feature for the shell's own hidden documents (the
   * controller host and the transient registration document): every
   * Permissions-Policy feature the tab delegation names
   * (tab-model.js TAB_ALLOW_ENTRIES, loaded before this file in
   * the container bundle) is denied here, spelled out because the
   * injected shell document has no Permissions-Policy header for
   * these frames to inherit.
   */
  var DENY_ALLOW = Y.tabModel.TAB_POLICY_FEATURES.map(function (feature) {
    return feature + " 'none'";
  }).join('; ');

  function remaining(deadline) {
    return deadline - performance.now();
  }

  /* `promise`, rejected with `message` once `ms` passes. The timer is
   * cleared however the promise settles. */
  function withTimeout(promise, ms, message) {
    if (!(ms > 0)) {
      var err = new Error(message);
      err.isTimeout = true;
      return Promise.reject(err);
    }
    var timer = null;
    return Promise.race([
      promise,
      new Promise(function (_resolve, reject) {
        timer = setTimeout(function () {
          var err = new Error(message);
          err.isTimeout = true;
          reject(err);
        }, ms);
      })
    ]).then(function (value) {
      clearTimeout(timer);
      return value;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function create(deps) {
    /* The current host: { frame, promise, settled, resolve, reject,
     * discarded, discard, timer, onLoad, onError }.
     * `promise` settles with { api, frame, state } once the host document
     * has loaded; `discarded` rejects if the host is dropped while a call
     * is waiting on it, so no waiter is left pending on a dead document. */
    var hostState = null;
    var hostGeneration = 0;
    var prefixes = new WeakMap(); // tab -> { prefix, generation }
    var registering = null; // shared registerSW() attempt
    /* The discarded host's cookie jar and interacted origins,
     * captured as it is dropped and seeded into the next host
     * document as it loads: both live in the host document's
     * memory, so a controller generation change - a reconnect, a
     * poisoned host replaced - would otherwise sign every site
     * out and forget every interaction without a word. Cleared
     * once handed to a host, never replayed into a later one:
     * that host's own capture is the newer state, deletions
     * included. */
    var pendingControllerState = null;

    function captureControllerState(frame) {
      try {
        var api = frame.contentWindow &&
          frame.contentWindow.__yoroxyControllerHost;
        var state = api && api.dumpState && api.dumpState();
        if (state) pendingControllerState = state;
      } catch (err) { /* the state stands as it was captured before */ }
    }

    /*
     * Session storage, bound to the tab's life. The vendor shim
     * namespaces a tab's entries in this origin's session storage
     * by the tab frame's prefix (origin + '@~s~' + prefix + '@' +
     * key, vendor/scramjet/UPSTREAM.md), and a frame is bound to
     * its pooled iframe element: left alone, a closed tab's
     * entries resurrect in the unrelated tab that reuses the
     * element, a duplicate or window.open child starts empty
     * where a browser clones the entries, and a controller
     * generation change strands them under the old prefix. The
     * tab record therefore names the prefix its document stands
     * under (tab.sessionPrefix), any entries that have not
     * landed under it yet (tab.pendingSessionEntries: a copy
     * from snapshotSession, or the remainder a quota-full store
     * refused), and any earlier prefixes whose entries have
     * not all landed yet either (tab.sessionStalePrefixes).
     * A sandbox-restricted top tab's opaque storage namespace
     * stands on its record too (tab.sandboxNamespace, minted
     * by the patch plugin as its first restricted document
     * starts, or here as a copied session lands): a copy's
     * entries under the source tab's namespace are rewritten
     * to the receiving tab's own namespace as they land, so
     * the session clone arrives while the local storage
     * keyed by that namespace stays the source tab's alone.
     * adoptSession lands what is waiting as a load starts under
     * a prefix, writing only what has not landed - an entry
     * already standing under the destination is the document's
     * own and is never written over - and forgetSession
     * deletes every named namespace when the tab's element is
     * released, a partial destination included.
     */
    function sessionStore() {
      try { return global.sessionStorage || null; }
      catch (err) { return null; }
    }

    function sessionMarker(prefix) {
      return '@~s~' + prefix + '@';
    }

    /* The entries standing under `prefix`, as
     * [namespace, key, value] triples: the namespace is the real
     * origin, an opaque sandbox namespace, or the origin-less
     * 'null@' + prefix form, which adoptSession rewrites to the
     * prefix the entries land under. */
    function sessionEntriesUnder(store, prefix) {
      var marker = sessionMarker(prefix);
      var entries = [];
      for (var i = 0; i < store.length; i++) {
        var key = store.key(i);
        if (!key) continue;
        var at = key.indexOf(marker);
        if (at === -1) continue;
        var value = store.getItem(key);
        if (typeof value === 'string') {
          entries.push([key.slice(0, at),
            key.slice(at + marker.length), value]);
        }
      }
      return entries;
    }

    /* A fresh opaque namespace in the plugin's form
     * (scramjet-patch.js), for a tab receiving a copied
     * session before its first restricted document mints
     * one on the record. */
    function mintSandboxNamespace() {
      var bytes = new Uint8Array(16);
      try {
        global.crypto.getRandomValues(bytes);
      } catch (err) {
        for (var i = 0; i < bytes.length; i++) {
          bytes[i] = Math.floor(Math.random() * 256);
        }
      }
      return 'null@sandbox@' + Array.prototype.map.call(bytes,
        function (byte) {
          return ('0' + byte.toString(16)).slice(-2);
        }).join('');
    }

    function sessionEntryId(namespace, key) {
      return JSON.stringify([namespace, key]);
    }

    /* Entry groups in priority order, as one list standing
     * under `prefix`: the first group naming an entry wins, so
     * the standing document's entries beat a stale namespace's
     * and both beat a pending copy's. The origin-less
     * namespace is rewritten to `prefix` as entries move, and
     * a group's sandbox namespace (its source tab's top
     * document) to `sandboxNamespace`, the receiving tab's
     * own, where one stands. */
    function mergeSessionEntries(groups, prefix, sandboxNamespace) {
      var seen = Object.create(null);
      var entries = [];
      groups.forEach(function (group) {
        group.entries.forEach(function (entry) {
          var namespace = entry[0] === 'null@' + group.fromPrefix
            ? 'null@' + prefix
            : group.sandboxNamespace &&
                entry[0] === group.sandboxNamespace &&
                sandboxNamespace
              ? sandboxNamespace : entry[0];
          var id = sessionEntryId(namespace, entry[1]);
          if (seen[id]) return;
          seen[id] = true;
          entries.push([namespace, entry[1], entry[2]]);
        });
      });
      return entries;
    }

    function snapshotSession(tab) {
      if (!tab) return null;
      var pending = tab.pendingSessionEntries || null;
      var store = sessionStore();
      if (!store) {
        /* Nothing standing can be read; a pending copy is
         * still the session a duplicate clones. */
        return pending ? {
          fromPrefix: pending.fromPrefix,
          sandboxNamespace: pending.sandboxNamespace || null,
          entries: pending.entries.map(
            function (entry) { return entry.slice(); })
        } : null;
      }
      try {
        var groups = [];
        if (tab.sessionPrefix) {
          groups.push({ fromPrefix: tab.sessionPrefix,
            sandboxNamespace: tab.sandboxNamespace || null,
            entries: sessionEntriesUnder(store, tab.sessionPrefix) });
        }
        for (var i = tab.sessionStalePrefixes.length - 1; i >= 0; i--) {
          var stale = tab.sessionStalePrefixes[i];
          if (stale === tab.sessionPrefix) continue;
          groups.push({ fromPrefix: stale,
            sandboxNamespace: tab.sandboxNamespace || null,
            entries: sessionEntriesUnder(store, stale) });
        }
        if (pending) groups.push(pending);
        if (!groups.length) return null;
        var prefix = tab.sessionPrefix || pending.fromPrefix;
        var sandboxNamespace = tab.sandboxNamespace ||
          (pending && pending.sandboxNamespace) || null;
        return { fromPrefix: prefix,
          sandboxNamespace: sandboxNamespace,
          entries: mergeSessionEntries(groups, prefix,
            sandboxNamespace) };
      } catch (err) {
        return pending ? {
          fromPrefix: pending.fromPrefix,
          sandboxNamespace: pending.sandboxNamespace || null,
          entries: pending.entries.map(
            function (entry) { return entry.slice(); })
        } : null;
      }
    }

    /* The entries that did not land. A quota-full store
     * refuses partway - the namespaces of every tab share the
     * one session-storage quota, so a copied session can fill
     * it - and the entries that did land stand. Where the tab
     * already stands under the destination (`skipPresent`),
     * an entry standing there is the document's own - landed
     * by an earlier adopt, updated or written since - and
     * counts as landed without being written over. */
    function writeSessionEntries(store, entries, prefix, skipPresent) {
      var marker = sessionMarker(prefix);
      var unlanded = [];
      entries.forEach(function (entry) {
        var key = entry[0] + marker + entry[1];
        try {
          if (skipPresent && typeof store.getItem(key) === 'string') {
            return;
          }
          store.setItem(key, entry[2]);
        } catch (err) { unlanded.push(entry); }
      });
      return unlanded;
    }

    function deleteSessionEntries(store, prefix, landed, destPrefix) {
      var marker = sessionMarker(prefix);
      var keys = [];
      for (var i = 0; i < store.length; i++) {
        var key = store.key(i);
        if (!key) continue;
        var at = key.indexOf(marker);
        if (at === -1) continue;
        if (landed) {
          var namespace = key.slice(0, at);
          var name = key.slice(at + marker.length);
          if (!landed[sessionEntryId(namespace, name)] &&
              !(namespace === 'null@' + prefix &&
                landed[sessionEntryId('null@' + destPrefix, name)])) {
            continue;
          }
        }
        keys.push(key);
      }
      keys.forEach(function (key) {
        try { store.removeItem(key); } catch (err) { /* denied */ }
      });
    }

    function adoptSession(tab, prefix) {
      if (!tab || !prefix) return;
      var pending = tab.pendingSessionEntries || null;
      var stale = tab.sessionStalePrefixes;
      if (!pending && !stale.length && tab.sessionPrefix === prefix) {
        return;
      }
      var store = sessionStore();
      if (!store) {
        /* No store to land in: what is waiting stays waiting
         * for the next load's adopt rather than being dropped,
         * the tab standing under this prefix meanwhile and
         * the namespace it stood under named stale, so its
         * entries are still the tab's to land or forget. */
        if (tab.sessionPrefix && tab.sessionPrefix !== prefix &&
            stale.indexOf(tab.sessionPrefix) === -1) {
          stale.push(tab.sessionPrefix);
        }
        tab.sessionPrefix = prefix;
        return;
      }
      try {
        var groups = [];
        var sources = [];
        if (tab.sessionPrefix && tab.sessionPrefix !== prefix) {
          groups.push({ fromPrefix: tab.sessionPrefix,
            sandboxNamespace: tab.sandboxNamespace || null,
            entries: sessionEntriesUnder(store, tab.sessionPrefix) });
          sources.push(tab.sessionPrefix);
        }
        for (var i = stale.length - 1; i >= 0; i--) {
          if (stale[i] === prefix || stale[i] === tab.sessionPrefix) {
            continue;
          }
          groups.push({ fromPrefix: stale[i],
            sandboxNamespace: tab.sandboxNamespace || null,
            entries: sessionEntriesUnder(store, stale[i]) });
          if (sources.indexOf(stale[i]) === -1) sources.push(stale[i]);
        }
        if (pending) groups.push(pending);
        /* A copied session naming its source tab's sandbox
         * namespace lands under this tab's own: minted here
         * where the tab has none yet, so the plugin's first
         * restricted document reads the clone under the
         * namespace standing on the record, and the source
         * tab's local storage under its namespace is never
         * shared. */
        if (!tab.sandboxNamespace && groups.some(function (group) {
          return group.sandboxNamespace;
        })) {
          tab.sandboxNamespace = mintSandboxNamespace();
        }
        var entries = mergeSessionEntries(groups, prefix,
          tab.sandboxNamespace || null);
        var unlanded = writeSessionEntries(store, entries, prefix,
          tab.sessionPrefix === prefix || stale.indexOf(prefix) !== -1);
        var unlandedIds = Object.create(null);
        unlanded.forEach(function (entry) {
          unlandedIds[sessionEntryId(entry[0], entry[1])] = true;
        });
        var landed = Object.create(null);
        entries.forEach(function (entry) {
          var id = sessionEntryId(entry[0], entry[1]);
          if (!unlandedIds[id]) landed[id] = true;
        });
        /* A source namespace comes off whole once everything
         * landed; while a remainder waits, only its landed
         * copies come off, so a value the document updated or
         * deleted under the destination cannot resurface from
         * the source, and the quota they held is freed for
         * the retry. */
        sources.forEach(function (source) {
          deleteSessionEntries(store, source,
            unlanded.length ? landed : null, prefix);
        });
        tab.sessionPrefix = prefix;
        tab.sessionStalePrefixes = unlanded.length ? sources : [];
        tab.pendingSessionEntries = unlanded.length
          ? { fromPrefix: prefix,
              sandboxNamespace: tab.sandboxNamespace || null,
              entries: unlanded } : null;
      } catch (err) {
        /* Denied reading what is waiting: it stands where it
         * is, named stale beside the prefix the tab now
         * stands under, for the next adopt. */
        if (tab.sessionPrefix && tab.sessionPrefix !== prefix &&
            stale.indexOf(tab.sessionPrefix) === -1) {
          stale.push(tab.sessionPrefix);
        }
        tab.sessionPrefix = prefix;
      }
    }

    function forgetSession(tab) {
      if (!tab) return;
      tab.pendingSessionEntries = null;
      var prefixes = [];
      if (tab.sessionPrefix) prefixes.push(tab.sessionPrefix);
      tab.sessionStalePrefixes.forEach(function (prefix) {
        if (prefixes.indexOf(prefix) === -1) prefixes.push(prefix);
      });
      tab.sessionPrefix = null;
      tab.sessionStalePrefixes = [];
      tab.sandboxNamespace = null;
      var store = sessionStore();
      if (!store) return;
      prefixes.forEach(function (prefix) {
        try { deleteSessionEntries(store, prefix); }
        catch (err) { /* denied: the entries stand */ }
      });
    }

    /* The host document is gone or being replaced: every cached prefix
     * belongs to its controller and must not be handed out again. The
     * generation counter binds each cached prefix to its host. Only the
     * current host can be dropped: a stale frame's late failure must not
     * take down the host that replaced it. Waiters on the dropped host
     * are rejected at once instead of being left to their deadlines. */
    function dropHost(frame) {
      if (!hostState || frame !== hostState.frame) return;
      var state = hostState;
      hostState = null;
      hostGeneration++;
      prefixes = new WeakMap();
      clearTimeout(state.timer);
      frame.removeEventListener('load', state.onLoad);
      frame.removeEventListener('error', state.onError);
      /* Before the document goes: its cookie jar and interacted
       * origins are handed to the next host (above). A host whose
       * document was already replaced answers no state, and the
       * capture standing from before it is kept. */
      captureControllerState(frame);
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      /* The discard error is made here, not held on the state for
       * the host's life: an Error kept standing keeps its stack
       * frames, and with them the scope of the call that created
       * the host - the first tab that navigated, and through its
       * record that tab's document, for as long as the host
       * stands. */
      var discardError = new Error('Controller host was discarded');
      if (!state.settled) {
        state.settled = true;
        state.reject(discardError);
      }
      state.discard(discardError);
      if (state.controllerReady && !state.deliberateDrop && deps.onHostLost) {
        try { deps.onHostLost(); } catch (err) { /* the notice must not break the drop */ }
      }
    }

    function cachedPrefix(tab) {
      var entry = prefixes.get(tab);
      return entry && entry.generation === hostGeneration ? entry.prefix : null;
    }

    function host(deadline) {
      if (hostState) return hostState.promise;
      var frame = document.createElement('iframe');
      var state = {
        frame: frame,
        settled: false,
        timer: null
      };
      state.promise = new Promise(function (resolve, reject) {
        state.resolve = resolve;
        state.reject = reject;
      });
      state.discarded = new Promise(function (_resolve, reject) {
        state.discard = reject;
      });
      /* Waiters race on `discarded` only while they wait; a drop nobody is
       * racing on must not surface as an unhandled rejection. */
      state.discarded.catch(function () {});
      function settle(fn, arg) {
        if (state.settled) return;
        state.settled = true;
        clearTimeout(state.timer);
        /* The load listener stays: a later load means the host document
         * was replaced (see onLoad). dropHost removes it. */
        frame.removeEventListener('error', state.onError);
        fn(arg);
      }
      state.onLoad = function () {
        if (state.settled) {
          /* The host document navigated or reloaded after starting: its
           * controller is gone, so drop it and let the next ensure()
           * build a fresh host. */
          dropHost(frame);
          return;
        }
        try {
          var api = frame.contentWindow.__yoroxyControllerHost;
          if (!api) throw new Error('Controller host did not start');
          /* The previous host's state, seeded before any ensure()
           * can start this host's controller, so the first load
           * through it already carries the cookies. Handed over
           * once, as pendingControllerState's comment says. */
          if (pendingControllerState) {
            var carried = pendingControllerState;
            pendingControllerState = null;
            try { api.seedState(carried); }
            catch (err) { /* the new controller starts empty */ }
          }
          settle(state.resolve, { api: api, frame: frame, state: state });
        } catch (err) {
          settle(state.reject, err);
        }
      };
      state.onError = function () {
        settle(state.reject, new Error('Controller host failed to load'));
      };
      var loadBudget = Math.min(HOST_LOAD_TIMEOUT_MS, remaining(deadline));
      state.timer = setTimeout(function () {
        settle(state.reject, new Error('Controller host load timed out'));
      }, Math.max(0, loadBudget));
      frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden';
      frame.tabIndex = -1;
      frame.title = 'Proxy controller';
      frame.setAttribute('aria-hidden', 'true');
      frame.setAttribute('allow', DENY_ALLOW);
      frame.addEventListener('load', state.onLoad);
      frame.addEventListener('error', state.onError);
      frame.src = Y.url.abs('/internal/controller-host.html');
      hostState = state;
      document.body.appendChild(frame);
      /* A host that failed to load is discarded so the next call builds a
       * fresh one. Only when it is still the current host; a newer host
       * is not this failure's to drop. */
      state.promise.catch(function () { dropHost(frame); });
      return state.promise;
    }

    /*
     * Worker registration alone, for warming up before the first web
     * navigation needs the controller. No host document is created.
     *
     * Registering needs a real document: the injected shell runs in an
     * about:blank document, which has no service-worker client, so a
     * registration attempted from the shell document itself always fails
     * there. The window handed to the registrar is therefore the host
     * document's when a host exists, and otherwise this document's; the
     * only caller is the boot registration on the real container page.
     */
    function registerSW() {
      if (registering) return registering;
      var attempt;
      var hostWin;
      try {
        hostWin = hostState && hostState.frame.contentWindow;
        if (hostWin && !hostWin.__yoroxyControllerHost) hostWin = null;
      } catch (err) {
        hostWin = null;
      }
      attempt = Y.sw.register(hostWin || global);
      registering = attempt.then(function () {}, function (err) {
        registering = null;
        throw err;
      });
      /* A settled attempt is not shared with later callers: the next call
       * registers again and re-checks the worker, as in sw-register.js. */
      registering.then(function () { registering = null; }, function () {});
      return registering;
    }

    /*
     * One attempt at `work(hostRef)` against the current host, under the
     * shared deadline. Every way an attempt can lose its host - discarded
     * under it, replaced, the host document failing to load, or the work
     * itself failing or timing out inside the host (which poisons that
     * document) - discards the host and, while attempts remain and enough
     * of the budget is left to hand a fresh host, starts over on a fresh
     * host within the same deadline. Only when attempts or budget run out
     * is the failure reported. A successful retry is this call's success.
     */
    function attempt(deadline, attemptsLeft, work) {
      return withTimeout(host(deadline), remaining(deadline),
        'Controller host load timed out').then(function (hostRef) {
        if (hostRef.state !== hostState) {
          /* The host this call waited on was already replaced: start over
           * against the current one instead of using a dead document. */
          if (attemptsLeft > 1) return attempt(deadline, attemptsLeft - 1, work);
          throw new Error('Controller host was replaced while starting');
        }
        var budget = remaining(deadline) - HOST_BUDGET_MARGIN_MS;
        if (budget <= 0) {
          /* This call's budget is spent; the host may be healthy
           * or starting for another caller, and dropping it would
           * strand every tab on it for one call's deadline. */
          var spent = new Error('Controller start timed out');
          spent.isTimeout = true;
          throw spent;
        }
        /* Callers sharing this host's start: one caller's
         * deadline expiring must not discard the host under the
         * others still waiting within theirs. */
        hostRef.state.activeAttempts =
          (hostRef.state.activeAttempts || 0) + 1;
        return withTimeout(
          Promise.race([work(hostRef, budget), hostRef.state.discarded]),
          remaining(deadline), 'Controller start timed out'
        ).then(function (value) {
          hostRef.state.activeAttempts--;
          if (hostRef.state !== hostState) {
            /* Discarded after the work reported success: its controller
             * is gone, so the result cannot be trusted. Retry on the
             * current host within the same deadline. */
            if (attemptsLeft > 1 && remaining(deadline) > HOST_BUDGET_MARGIN_MS) {
              return attempt(deadline, attemptsLeft - 1, work);
            }
            throw new Error('Controller host was replaced while starting');
          }
          /* Ready means a controller actually started: work that
           * was superseded before ensuring one reports so and
           * does not mark the host ready ahead of the fact. */
          if (!value || value.controllerReady !== false) {
            hostRef.state.controllerReady = true;
          }
          return value;
        }, function (err) {
          hostRef.state.activeAttempts--;
          /* Only a failure that condemns the host discards it: the
           * host poisoned itself starting (its wasm modules cannot
           * be retried in place), it was discarded under this call,
           * or the call timed out with the host's state unknown.
           * A failure belonging to the one navigation (its frame
           * would not load) leaves the controller serving every
           * other tab, and retrying it on a fresh host would only
           * repeat the navigation. Only when it is still the
           * current host; a newer host is not this failure's to
           * drop. With attempts and budget left, a condemned host
           * is retried on a fresh one within the same deadline. */
          var poisoned;
          try {
            poisoned = !!(hostRef.api.isPoisoned &&
              hostRef.api.isPoisoned());
          } catch (ignore) { poisoned = true; }
          var condemned = poisoned ||
            ((err && err.isTimeout) && !hostRef.state.activeAttempts) ||
            hostRef.state !== hostState;
          if (!condemned) throw err;
          dropHost(hostRef.frame);
          if (attemptsLeft > 1 && remaining(deadline) > HOST_BUDGET_MARGIN_MS) {
            return attempt(deadline, attemptsLeft - 1, work);
          }
          throw err;
        });
      }, function (err) {
        /* The host load itself failed or timed out; host() has already
         * discarded that frame. With attempts and budget left, the call
         * retries on a fresh host within the same deadline. */
        if (attemptsLeft > 1 && remaining(deadline) > HOST_BUDGET_MARGIN_MS) {
          return attempt(deadline, attemptsLeft - 1, work);
        }
        throw err;
      });
    }

    function ensure() {
      var deadline = performance.now() + CONTROLLER_TIMEOUT_MS;
      return attempt(deadline, MAX_HOST_ATTEMPTS, function (hostRef, budget) {
        return hostRef.api.ensure(budget);
      }).then(function () {});
    }

    function navigate(tab, url, isValid, initiatorOrigin, referrer) {
      var deadline = performance.now() + CONTROLLER_TIMEOUT_MS;
      return attempt(deadline, MAX_HOST_ATTEMPTS, function (hostRef, budget) {
        var generation = hostGeneration;
        /* A navigation the caller has already superseded does not even
         * wait for the controller, let alone load - and does not
         * mark the host ready for a controller it never started. */
        if (isValid && !isValid()) return { controllerReady: false };
        return hostRef.api.navigate(tab.iframe, url, deps.getShell, isValid, budget, initiatorOrigin, referrer,
          function (prefix) {
            /* The load is about to start under this prefix: the
             * tab's session entries move or land there first, so
             * the document reads its own session storage, and
             * the prefix is cached for ensureFrame. Bookkeeping
             * around a load starting: its failure must not fail
             * (or repeat) the navigation. */
            try {
              adoptSession(tab, prefix);
              if (prefix && generation === hostGeneration) {
                prefixes.set(tab, { prefix: prefix, generation: generation });
              }
            } catch (err) { /* ensureFrame re-derives it on use */ }
          });
      }).catch(function (err) {
        prefixes.delete(tab);
        throw err;
      });
    }

    function ensureFrame(tab) {
      var known = cachedPrefix(tab);
      var state = hostState;
      if (!state) return null;
      var api;
      try {
        api = state.frame.contentWindow &&
          state.frame.contentWindow.__yoroxyControllerHost;
      } catch (err) {
        api = null;
      }
      if (!api) {
        /* A host that had loaded and now offers no api is gone or
         * was replaced without a load event the shell saw: discard
         * it, cached prefix or not, and report no prefix, so the
         * caller abandons the load it was planning. A host still
         * loading has no api yet and is left to finish. */
        if (state.settled || known) dropHost(state.frame);
        return null;
      }
      try {
        if (api.isPoisoned && api.isPoisoned()) {
          /* Poisoned after the prefix was cached (or before any prefix):
           * the cached prefix would route into a dead controller. */
          dropHost(state.frame);
          return null;
        }
        /* Frames are keyed by the iframe element in the host, so a pooled
         * iframe reused for a new tab reuses its existing frame (and the
         * prefix cached here is per tab record, not per element). A
         * cached prefix is verified against the live host on every use,
         * not trusted on its own. */
        var prefix = api.ensureFrame(tab.iframe, deps.getShell);
        if (!prefix) {
          /* No prefix from a host whose controller had started
           * means the controller is gone; from one that has not,
           * it may simply not be ready yet, which is not a
           * failure. */
          if (known || state.controllerReady) dropHost(state.frame);
          return null;
        }
        prefixes.set(tab, { prefix: prefix, generation: hostGeneration });
        return prefix;
      } catch (err) {
        /* The host answered with a throw: a loaded host that
         * cannot be asked is dead, whatever was cached. */
        if (state.settled || known) dropHost(state.frame);
        return null;
      }
    }

    /* Fetches a proxied address through the host document: the
     * worker intercepts requests from documents it controls, and
     * the host is one, where the shell document in the launcher's
     * about:blank window is not. Null when no host stands. */
    function fetchProxied(path, signal, credentials) {
      var state = hostState;
      if (!state) return null;
      var api;
      try {
        api = state.frame.contentWindow &&
          state.frame.contentWindow.__yoroxyControllerHost;
      } catch (err) {
        api = null;
      }
      if (!api || !api.fetchProxied) return null;
      try {
        if (api.isPoisoned && api.isPoisoned()) return null;
        return api.fetchProxied(path, signal, credentials);
      } catch (err) {
        return null;
      }
    }

    function reconnect() {
      if (hostState) {
        hostState.deliberateDrop = true;
        dropHost(hostState.frame);
      }
      return ensure();
    }

    function deleteCookies(host) {
      /* Through attempt(), as ensure() is: a host that has not
       * started is started, and one whose worker is gone is
       * discarded and replaced, so the answer never depends on
       * whether this shell happened to have navigated yet. */
      var deadline = performance.now() + CONTROLLER_TIMEOUT_MS;
      return attempt(deadline, MAX_HOST_ATTEMPTS,
        function (hostRef) {
          return hostRef.api.deleteCookies(host);
        });
    }

    function connectionState() {
      return hostState && hostState.controllerReady ? 'ready' : 'none';
    }

    return { registerSW: registerSW, ensure: ensure, navigate: navigate, ensureFrame: ensureFrame, fetchProxied: fetchProxied, reconnect: reconnect, connectionState: connectionState, deleteCookies: deleteCookies, snapshotSession: snapshotSession, adoptSession: adoptSession, forgetSession: forgetSession };
  }

  Y.containerScramjet = { create: create, CONTROLLER_TIMEOUT_MS: CONTROLLER_TIMEOUT_MS };
})(window);
