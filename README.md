# Yoroxy

A web proxy with a tabbed browser UI. [Scramjet](https://github.com/MercuryWorkshop/scramjet) v2.1.0 running in the browser rewrites pages, traffic goes from the libcurl transport through a Wisp WebSocket to the server, and the server makes the TCP connection to the destination.

For `https://` destinations, TLS terminates in the browser (libcurl): the server sees the connection target (hostname and port, which it resolves and dials) and the encrypted bytes, not the content. For `http://` destinations there is no encryption, and the server and the network path can read the traffic.

The UI is in English only.

## Quick start

Requires Node.js 22 or later.

```sh
npm ci --omit=dev
npm start          # http://localhost:8080
```

Opening `/` opens the shell in a new `about:blank` tab and sends the original tab to `https://www.google.com`. If the browser blocks that pop-up, the launcher page explains what happened and offers a button to open the shell instead. A share link (`/#goto=…`) names its destination on the launcher page before the shell opens. Proxied pages work only while the shell tab is alive; closing or reloading it discards every tab (the shell asks before unloading), unless session restore is turned on in Settings (see Saved pages).

To run Yoroxy only for yourself on your own machine, use local mode:

```sh
npm run start:local
```

| | `npm start` | `npm run start:local` |
| --- | --- | --- |
| Listen address | All interfaces (set with `HOST`) | Loopback only (`127.0.0.1` by default; another loopback address may be set with `HOST`, anything else fails startup) |
| Proxy destinations | Public addresses; loopback and this host's own addresses only for a connection from this machine itself, private addresses only when the operator opens them (see [SECURITY.md](SECURITY.md)) | Loopback and private addresses for every connection |
| Rate limiting | Yes | No (connection, stream, and byte caps still apply) |

Local mode is enabled only by `npm run start:local`; no environment variable enables it. In local mode a non-loopback `HOST` or a non-zero `TRUSTED_PROXY` is a startup error.

## Using the shell

- **Tabs**: at most 50 by default, configurable in Settings from 5 to 100. Drag to reorder, middle-click to close, right-click for Reload (or Stop loading) / Duplicate / Mute site or Unmute site / Pin tab or Unpin tab / Bookmark or Remove bookmark / Copy address / Share link / Site settings and data / History / Move / Close tab / Close other tabs / Close tabs to the right (or below, in vertical layout), with counts on the bulk-close items. Double-click or middle-click the empty strip for a new tab; right-click it for the strip menu; the wheel scrolls an overflowing horizontal strip. The tab-count button lists every open tab by name (in the narrow vertical layout it opens the tab drawer instead), and the main menu (⋮) holds Home, New tab, Reopen closed tab (with how many are available), Duplicate tab, Close tab, Bookmark or Remove bookmark, Copy address, Share link, Site settings and data, History, Bookmarks, Downloads, Find…, a Zoom row showing the current percent with − / + buttons (stepping it does not close the menu), Keyboard shortcuts, and Settings. Dropping text or a link on a tab opens it in that tab, on the empty strip or the New Tab button in a new tab, and on the address bar in the current tab. Duplicating copies the tab's history; a duplicate is not pinned, even when its source is. A pinned tab sits at the left of the strip (the top in vertical layout), icon-only with no close button, ahead of every unpinned tab: dragging, Alt+Arrow and the menu's Move items reorder within the pinned and unpinned groups but never across the boundary, and a tab a pinned page opens lands after the pinned group. Middle-click, Delete and Alt+W do not close a pinned tab, and Close other tabs / Close tabs to the right spare pinned tabs (their counts do too); the tab menu's and main menu's Close tab closes one explicitly, and reopening it restores the pin. A tab playing sound carries a speaker button; clicking it, or Mute site in the tab menu, mutes the site — every tab on that origin, including copies and tabs opened later in the same shell, has its media elements (in nested frames and added after load too) held muted, and the page cannot unmute itself. Leaving the site unmutes the tab and returning re-mutes it; the mute is held in memory for the life of the shell and is not stored. Page zoom steps through 25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400 and 500% with Ctrl+Plus / Ctrl+Minus (Ctrl+= is Plus), Ctrl+0 resets it, and the main menu's Zoom row steps it too; while the level is not 100% a zoom button in the address bar names it and opens a popup with the percent, the step buttons, and Reset zoom. The level belongs to the site: every tab on that origin, including copies and tabs opened later in the same shell, shows it, leaving the site returns the tab to that site's level, and each internal page (`yoroxy://settings`, `yoroxy://newtab`, and the rest) keeps a level of its own, the Settings sections sharing one. Only the page zooms, never the shell interface around it. Zoom levels are held in memory for the life of the shell (at most 200 sites and internal pages, oldest first out) and are not stored: a stored list would name sites visited, and saved pages are opt-in, so zoom follows the site mute instead — it is not in Settings, export or import, reset does not touch it, and it is gone when the shell closes. Closing the last tab opens a New Tab. Ctrl/Cmd-click and middle-click on a link open a background tab; Shift-click opens a foreground tab. A blocked pop-up is reported with a toast that can open it. Right-clicking, long-pressing or Alt+ArrowDown on Back / Forward lists that direction's history entries to jump to, with the full history below them. A tab with a site-permission request waiting for it carries a count badge. The site button beside the address bar opens a site panel naming the site's origin and whether its connection is encrypted, with Copy address, Bookmark, Share link and Site settings and data; the saved permissions and site-data deletion themselves live in Settings. While a page loads, the toolbar's reload button becomes Stop loading (Escape stops it too). Right-click menus are the shell's only on the tab strip, the New Tab button and Back / Forward; inside a proxied page the browser's and page's own context menu applies, so there is no shell menu for links or images. Downloads use the browser's own handling: a trusted plain click on a `blob:`/`data:` link with a `download` attribute, or on a same-origin link with one, downloads and is announced with a toast; a cross-origin `download` attribute is ignored and the click navigates, as in a browser.
- **Address bar**: a host name opens over `https://` (loopback hosts over `http://`); anything else is a search with the default engine. `yoroxy://newtab`, `yoroxy://history`, `yoroxy://bookmarks`, `yoroxy://downloads`, `yoroxy://settings` (with `yoroxy://settings/appearance`, `/search`, `/content`, `/shortcuts`, and `/reset` naming a section), `yoroxy://version`, `yoroxy://error`, and `about:blank` are recognised; any other `yoroxy://` address shows an error instead of searching. Unsupported schemes (`mailto:`, `javascript:`, any other `scheme://…` or bare `scheme:…` shape) and malformed `http(s)` addresses show an error instead of searching; host-with-port input (`localhost:8080`, `nas:5000`) and search operators (`site:example.com`) keep their usual reading. Input containing credentials is never sent to a search engine, and passwords are not shown in the address bar. Each tab keeps its own address-bar draft; Escape discards it, Alt+Enter opens the input in a new tab, and Ctrl+Enter completes a single word to `www.<word>.com` (Shift+Enter `.net`, Ctrl+Shift+Enter `.org`); the New Tab search box follows the same Enter rules and names the default search engine under the box. The bookmark star is filled while the current page is bookmarked, and pressing it then removes the bookmark, with an Undo notification. Typed text that differs from the tab's address is marked Edited, with a clear button; an address past the length limit says so inline. An http site, and an address whose fragment stands readable in the proxied address, are named in a warning bar under the toolbar.
- **Shortcuts**: Ctrl+Plus / Ctrl+Minus zoom the page in and out (Ctrl+= is Plus; a held key steps through the levels), Ctrl+0 resets the zoom, Ctrl+F find in page, Ctrl+G / Ctrl+Shift+G and F3 / Shift+F3 next / previous match (a held key steps through the matches), Alt+T new tab, Alt+W close tab (a pinned tab stays), Alt+Shift+T reopen the last closed tab, Alt+L / Alt+D focus the address bar, Alt+1–8 activate a tab by position, Alt+9 the last tab, Alt+PageDown / Alt+PageUp next / previous tab, Alt+Left / Alt+Right back / forward, Alt+R or F5 reload, Alt+Home home, Alt+B bookmarks, Alt+Shift+B bookmarks the current page or removes its bookmark, Alt+H history, Alt+J downloads, Alt+Z uses the newest notification action (such as Undo), Escape closes the tab drawer, a panel, or stops loading, mouse back/forward buttons for history. These work while focus is in the interface, in a proxied page, and on the internal pages; a page that claims a key with an accesskey keeps it, held keys do not repeat a shortcut (zoom and find-next / find-previous excepted), and IME composition keys are left alone. Alt or Meta beside Ctrl is neither a zoom nor a find chord. While a menu is open it owns the keyboard and shell shortcuts do not run, zoom excepted (the menu's Zoom row follows it; the find chords are claimed so the browser's own find stays out, and do not run); while a site-permission prompt is open, only opening, closing and switching tabs and zoom run. Escape closes the drawer, the find bar or a panel, discards the address draft, or stops loading, in that order; in a proxied page Escape is the page's first. Home (Alt+Home, the toolbar button, the menu) opens the New Tab page in the current tab. Settings → Keyboard shortcuts lists them by where they apply, including the tab-strip keys (arrows, Alt+Arrow to move, Delete to close, Shift+F10 for the tab menu). (Ctrl+T and friends belong to the browser and cannot be used.)
- **Find in page**: Ctrl+F or the main menu's Find… opens a find bar at the top right, under the toolbar. It is a bar in the layout, like the toasts, so the page slot shrinks while it is open and the page stays reachable. Typing searches at once: every match is highlighted, the current one in a stronger colour, with the count beside the query (`0/0`, marked in the danger colour, when nothing matches). Enter or the next button steps to the next match, Shift+Enter or the previous button to the one before, wrapping at both ends, and the current match is scrolled into view, at any zoom level. Escape closes the bar, clears the highlights and returns focus to the page. Selected text in the page seeds the query on open; otherwise the tab's last query stands, selected. The bar belongs to the tab: switching tabs shows the incoming tab's bar, query and count, and switching back keeps the place. A navigation, a reload or the page rewriting itself re-searches under the open bar. Matching is case-insensitive, a run of whitespace matches as one space, and a match may span inline elements. The rendered text of nested frames the shell can reach, open shadow trees and slotted text is searched; hidden text, form-field values, closed shadow trees, canvas and other replaced content, image alt text and other attributes, and frames the shell cannot reach are not. At most 1000 matches are highlighted and counted, and one search scans a bounded amount of text, so on a huge page the count can be a lower bound, shown with a `+`. The query is at most 512 characters, is held in memory per tab only, and is never stored or sent anywhere. Highlighting uses the CSS Highlight API where the browser has it and does not rewrite the page's DOM; where it does not, only the current match is shown, as the document's selection, and the count is the same.
- **Saved pages** (off until turned on in Settings → Saved pages): bookmarks (at most 200, on `yoroxy://bookmarks`, where they can be searched, edited, and all opened in new tabs), restoring closed tabs (the last 25, on `yoroxy://history` with the open tabs' history and the saved session), restoring the previous session's tabs, and the download list (the last 200 downloads started, on `yoroxy://downloads`). Nothing is stored for a feature that is off, turning one off deletes what it stored, and addresses with credentials or longer than 8192 characters are never stored. Closing a tab offers Undo either way, and the last 25 close actions can be reopened (Alt+Shift+T or the menus) from memory only: that stack is never written to storage and is gone when the shell closes, whatever the saved-pages settings say. Turning a feature off asks first, naming how much it deletes, and can be undone; turning session restore on saves the open web tabs at once, pinned tabs included as pinned. The saved session is restored from the History page (Restore all), not by itself. The download list records when a download started, its file name, and the site it came from — plus, for a same-site download, its address, so it can be fetched again; a page-generated (`blob:`/`data:`) download has no address to fetch again, and the browser's download progress is not shown, so no finished state is claimed. Address-bar and New Tab suggestions (at most 8, no source taking more than half while another has matches) come from bookmarks, closed tabs, and open tabs' history, on this device only; nothing is sent to a search engine for suggestions. The New Tab page lists up to 12 saved pages per group, with a link to the full list. The internal pages link to each other at the top, and deletions on them stack in an undo bar (Ctrl+Z takes them back newest first).
- **Settings** (gear icon, the main menu, or `yoroxy://settings`): appearance (theme — System, Light or Dark; tab layout — horizontal / vertical, vertical becoming a drawer on narrow windows; and the tab limit), search engines, the saved-pages switches, site permissions, site settings and data, the share link, keyboard shortcuts, export/import, and reset. `yoroxy://settings/appearance`, `/search`, `/content`, `/shortcuts`, and `/reset` open at those sections. A search box at the top filters the sections (synonyms included), and section links sit under it. Settings are stored in the browser's local storage for this origin; where storage is unavailable they are kept in memory, a warning is shown, and they are lost when the shell closes. A saved value that cannot be read can be copied out or discarded from the warning banner. Export downloads one JSON file with the settings and saved pages (a search engine whose URL contains credentials is left out); import validates the file, shows what it holds, asks, and can be undone. Reset is its own section: it lists what will be deleted, asks, and can be undone. `yoroxy://version` names the version, where settings are kept, the licence, and the vendored components; the Discord invite is linked there and on the New Tab page. A share link's destination is named before copying; the link does not expire, cannot be revoked, and its address is obfuscated, not encrypted.

### Search engines

The default is Startpage. Built in: Startpage, DuckDuckGo, Bing, Google, Yahoo, Brave. Custom engines can be added (at most 20; name at most 40 characters; template at most 2048 characters, must contain `%s` for the query, and `%s` may not be in the host part). A template using `http://` or containing credentials draws a warning. Deleting the custom engine that is the default falls back to Startpage.

### Site permissions

When a proxied site asks for one of the 30 powerful features the shell confirms (camera, microphone, location, gamepads, one-time codes, federated sign-in, the media device list, and the like), the shell shows a dialog naming the site's real origin — and the top site's, when the request comes from an embedded frame — and the feature, with **Block**, **Always allow**, and **Allow**. A request for several features carries a checkbox per feature, and an allowing answer covers the checked ones; the rest are refused, and the site proceeds with the allowed part where it can (a camera-only stream, say). The request runs only if you allow it, and the browser's own prompt or device picker may still follow. Dismissing the dialog (Escape or a backdrop click) refuses the request without a cooldown. **Block** (and each unchecked feature) also refuses the same site asking again for the same feature in the same form for 5 minutes. **Always allow** is remembered per origin, feature, and request form (such as MIDI with or without sysex) for 90 days, up to 200 grants; it is not saved for `http://` sites, whose connection is not encrypted and whose origin is not authenticated, so the answer covers that request only. Grants are listed under **Settings → Site permissions** (`yoroxy://settings/content`), where each can be removed individually or all at once. A screen wake lock, speaker selection, persistent storage itself, and protected media that needs no persistent identifier are allowed without asking. A request from a background tab waits until its tab is brought forward (the tab carries a waiting-count badge, and the request expires after 60 seconds with a notice); a dialog left unanswered for 120 seconds is withdrawn, the request denied, and a notice shown. At most 8 requests wait at once; one past that is refused with a notice. Grants are listed grouped by site with their remaining days, and the filter matches site and feature names. A trusted click on a link with an unknown scheme (not `mailto:`, `tel:`, or `sms:`) asks for confirmation before the address is handed to another app, every time. See [SECURITY.md](SECURITY.md) for the full list of prompted, unprompted, and always-denied features.

## Deploying

Yoroxy is a public proxy by design: the bundled server speaks plain HTTP only and has no authentication or access control, and none is configurable. Anyone who can reach it can use it as a relay to arbitrary TCP destinations (except UDP and the blocked destination ports in [SECURITY.md](SECURITY.md), which include mail submission, SSH, SMB, and database ports); the same-site check on the WebSocket stops browser-driven abuse from other sites, but non-browser clients can forge the headers it reads. The operator pays for the bandwidth, and destinations see the server's egress address, so abuse by any visitor — port scanning, scraping, attacks on third parties — is attributed to that address and can draw complaints, block-listing, or provider action against it. The rate limits and caps in [SECURITY.md](SECURITY.md) bound the volume; they do not identify visitors or make the relay private. Expose an instance publicly only if that is intended; to run Yoroxy only for yourself, use local mode on your own machine. Read [SECURITY.md](SECURITY.md) before exposing an instance.

A public deployment needs:

- **A dedicated origin** (its own subdomain). Everything is served from absolute paths, the service worker scope is `/`, and settings and proxied-site storage live on this origin, so sharing an origin with another app collides. The shell cannot be embedded in another site's iframe.
- **HTTPS termination in front** (a reverse proxy), because the service worker requires a secure context and plain-HTTP delivery would let a network attacker replace the shell. The proxy must forward the `/wisp/` WebSocket upgrade and preserve `Host` and `Origin`.
- **`TRUSTED_PROXY` set to the number of reverse proxies in front**, when there are any, and `TRUSTED_PROXY_SOURCES` set to those proxies' address ranges when the server can also be reached directly, so a client bypassing the proxy cannot present forwarded headers of its own. Every one of them must append its own entry to `X-Forwarded-For`, `X-Forwarded-Host`, and `X-Forwarded-Proto`. If the forwarded chain is shorter than the hop count, none of it is believed. Setting `TRUSTED_PROXY` without proxies in front lets clients spoof their source address; leaving it unset behind a proxy makes every visitor share one rate-limit bucket. `Forwarded` and `X-Forwarded-Port` are never read.

Resource sizing: the caps in [SECURITY.md](SECURITY.md) add up to roughly 6,100 sockets — up to 1,024 HTTP connections, 512 Wisp connections, 4,096 upstream streams, and a 512-unit connecting budget that counts every simultaneous connection attempt beyond a stream's first — plus the listener, resolver, and file descriptors. Give the process a file-descriptor limit of at least 8,192 (`ulimit -n` / `LimitNOFILE`); under a lower limit the caps are unreachable and connections fail with `EMFILE` first. Counted queued bytes pause producers at 256 MiB overall, but that is a pause threshold, not a hard memory cap: chunks already in hand, copies in flight, socket buffers, and the preloaded static bodies sit on top of it, so provision at least 1 GiB of RAM for an instance expected to reach the caps.

The process shuts down gracefully on SIGINT/SIGTERM (forced after 5 seconds; a second signal exits immediately) and exits on unexpected errors, so run it under a supervisor that restarts it. With `PORT=0` the chosen port is printed in the startup log.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Listen port, `0`–`65535`. `0` lets the OS pick a free port |
| `HOST` | All interfaces | Listen address: an IP address (bracketed IPv6 accepted) or a host name the resolver maps to one. In local mode the default is `127.0.0.1` and only loopback addresses or `localhost` may be specified; `localhost` binds wherever the resolver points it |
| `TRUSTED_PROXY` | `0` | Number of reverse proxies in front, `0`–`10`; see Deploying. Must be `0` (or unset) in local mode |
| `TRUSTED_PROXY_SOURCES` | Any source | Comma-separated CIDR ranges the connection must come from for `TRUSTED_PROXY` to apply; set it to the reverse proxies' addresses. Only meaningful with `TRUSTED_PROXY` set |
| `LIMIT_PROFILE` | `standard` | Resource-limit profile: `standard`, or `small` scaled down for a small machine (128 Wisp connections, 1,024 upstream streams, 64 MiB queued bytes overall, and the rest in proportion) |
| `MAX_WISP_CONNECTIONS_PER_CLIENT` | `32` (`16` with `LIMIT_PROFILE=small`) | Simultaneous Wisp connections per client, overriding the profile |
| `MAX_WISP_CONNECTIONS_TOTAL` | `512` (`128` with `LIMIT_PROFILE=small`) | Simultaneous Wisp connections overall, overriding the profile |
| `MAX_CLIENT_BYTES_PER_SECOND` | `104857600` | Proxied bytes per second per client, both directions together; `0` removes the byte-rate limit. A burst of two seconds' worth is allowed before the rate binds |
| `ALLOWED_ORIGINS` | Unset | Comma-separated origins (`scheme://host[:port]`) whose pages may open Wisp connections in addition to this site's own pages, for embedding. Same-site requests are always allowed; non-browser clients are unaffected |
| `ALLOWED_DESTINATION_CIDRS` | Unset | Comma-separated CIDR ranges a destination address must lie in. Narrows where the proxy may connect; it never widens it |
| `ALLOW_PRIVATE_DESTINATIONS` | `0` | `1` lets every client reach private and carrier-grade NAT destination addresses (an intranet deployment) |
| `ALLOW_LINK_LOCAL_DESTINATIONS` | `0` | `1` lets every client reach link-local destination addresses |
| `ALLOW_LOOPBACK_DESTINATIONS` | `0` | `1` lets every client reach loopback and this host's own addresses |
| `ALLOWED_DESTINATION_PORTS` | Unset | Comma-separated ports; when set, only those destination ports are proxied |
| `BLOCKED_DESTINATION_PORTS` | Unset | Comma-separated ports refused in addition to the built-in blocked ports; the built-in set cannot be unblocked |
| `METRICS_LOG_INTERVAL_SECONDS` | `0` | Log a counters snapshot (connections, streams, bytes, refusals; no client addresses or destination hosts) on this interval; `0` logs none. There is no HTTP endpoint for the counters |

Invalid values fail startup with an error. These are all the environment variables the server reads, and there is no configuration file. Cloud metadata addresses are refused as destinations whatever the destination variables say.

## Architecture

The shell has two layers, plus a hidden host document:

- **Launcher** (`public/index.html`): injects the shell into an `about:blank` window and opens it.
- **Container** (`public/container.html`): holds tabs, history, and state. Tabs are same-origin iframes side by side (100 at most).
- **UI** (`public/shell-ui.html`): tab bar, address bar, find bar, dialogs. It runs in a `sandbox="allow-scripts"` iframe with an opaque origin and talks to the container only through validated `postMessage`.
- **controller-host** (`public/internal/controller-host.html`): a hidden document holding the Scramjet controller and the libcurl transport. The controller lives in a real document so it can talk to the service worker even when the shell runs inside `about:blank`.
- **Patch plugin** (`public/assets/js/container/scramjet-patch.js`): enters proxied pages and routes `window.open`, link and form targets, history operations, and the like into the shell's tabs. It also intercepts powerful-feature requests and asks the shell before the page's API runs.
- **Server** (`src/server/`): serves the shell pages and static files and relays the `/wisp/` WebSocket. Pages carry CSP and, for external scripts, SRI. Static files are loaded into memory at startup; the wasm modules are validated at startup. Compressible bodies of at least 1 KB are also served gzip- or brotli-compressed per `Accept-Encoding`: each variant is built on the first request that selects it, cached for the life of the server, and dropped in favour of the plain body when it is not smaller. The large vendored bodies a first navigation needs have both compressed variants built shortly after the server starts listening (brotli is offered only in secure contexts, so a plain-HTTP first navigation selects gzip).

Proxied page URLs take the form `/sj/<controllerId>/<frameId>/<encoded real URL>`. They work only inside the shell that created them: they cannot be shared, bookmarked, or reopened after the shell closes (reloading a tab inside the shell works). The encoded part is the real URL's UTF-8 bytes XORed with a keystream and written as unpadded base64url behind a `~.` marker and a random nonce (`public/assets/js/common/url-codec.js`), so no readable part of the real URL — host, path, or query — appears in the proxied URL, a plain base64 decode of it yields no readable text either, and two encodings of one address differ, so an observer cannot tell that two proxied URLs name the same address or match a candidate address against one by encoding the candidate. The keystream is seeded from the URL's byte length and the nonce. The fragment stays percent-encoded and readable (a leading `~` is escaped), because the browser needs it for anchor scrolling and `location.hash`; fragments are not sent to the server. This is obfuscation against keyword scanning of request URLs, not encryption: the codec ships in the client, so anyone who reads it can decode, a filter that knows a URL it is looking for can encode that URL itself and match the result, and the encoded length reveals approximately the real URL's byte length. Cookies and storage are virtualized per site by Scramjet.

## Known limitations

- **Residual risk R1**: one known technique (`Object.getOwnPropertyDescriptors(window).top.get`) lets a proxied page reach the container document, and with it other tab documents, the settings in local storage, and the container's `__yoroxyShell` global. The UI document stays isolated by its opaque origin, and the container's CSP still stops the page from running new script in the container realm, but tab isolation is weakened. See [SECURITY.md](SECURITY.md).
- **Bot checks**: destinations see the server's egress address, shared by every visitor, and the traffic arrives through page rewriting and the libcurl TLS transport rather than an ordinary browser visit. Sites that challenge or block shared or datacenter addresses, or that fingerprint the connection, may present a CAPTCHA, restrict the session, or refuse it outright.
- **No UDP, so no real-time calls**: UDP streams are disabled, and the blocked destination ports (mail submission, SSH, SMB, databases, and the like; see [SECURITY.md](SECURITY.md)) are refused. Voice and video calls whose media runs over UDP (WebRTC in most deployments) do not connect; allowing camera or microphone in the site-permission prompt does not add a UDP path. Protocols with a TCP fallback (such as HTTP/3 falling back to TCP) use the fallback.
- **Browser extensions do not apply to proxied pages**: a proxied page's origin is this proxy's origin, so extension content scripts, site rules, and autofill keyed to the real site do not match it — password managers, translators, and ad blockers may not recognise the site — and extension pages (`chrome-extension://` and the like) are unsupported schemes in the address bar.
- **`blob:` and `data:` documents cannot be opened as tabs**: typing one in the address bar shows an error, and a link, form, or `window.open` to one is blocked rather than shown as an unpatched document. A page that generates a `blob:` document and expects to open it in a new tab or window fails at that step.
- **A site's own service worker and Web Push do not get the site's origin**: the proxy's service worker owns the `/` scope on this origin, so a proxied site's registration, offline support, and push subscription cannot operate under the site's real origin and scope and may fail. Push subscription is still gated by the site-permission prompt, and a notification a worker shows on its own is governed by the browser's permission for the proxy origin (see [SECURITY.md](SECURITY.md)).
- **Links and forms inside closed shadow DOM are not planned into shell tabs**: a closed shadow tree hides them from the patch, so the shell applies no tab handling to them — no foreground/background choice, named-tab reuse, or pop-up handling. The browser's native handling decides instead, which can navigate the frame natively or open a real browser window outside the shell's tab model. Open shadow DOM is planned normally.
- **Page zoom needs the CSS `zoom` property**: Chromium, Safari and Firefox 126 and later scale the page; in Firefox 121–125 the level is shown and remembered per site, but the page itself does not scale.
- **Find in page searches rendered text only**: closed shadow trees, form-field values, canvas and other replaced content, attributes such as image alt text, and frames the shell cannot reach are not searched, and a match split by a block boundary or a frame boundary is not found. The highlights live in the page's document, so a page that inspects its highlight registry can tell a search is running and which of its text matched, and can remove the highlights until the next step or page change puts them back. Escape closes the find bar while focus is in the interface; with focus in a proxied page Escape is the page's first, as everywhere in the shell. In browsers without the CSS Highlight API only the current match is shown, as the selection.
- **Site mute covers media elements**: sound a page makes without an `<audio>` or `<video>` element (Web Audio, for example) is neither shown by the speaker button nor muted, and media in a nested frame the shell cannot reach is not muted either. Muted sites are remembered only while the shell lives; they are not stored and do not appear in Settings.
- **The fragment is readable**: the host, path, and query of a proxied URL are obfuscated, but the fragment stays percent-encoded and readable in the proxied URL (it is not sent to the server). Anyone who sees that URL sees the fragment, so a secret placed in a fragment — a token in a `#...` link, for example — is not hidden by the proxy. The obfuscation itself is not encryption either (see Architecture).
- Destination addresses are restricted by an allow-list (see [SECURITY.md](SECURITY.md)); private destinations need local mode or `ALLOW_PRIVATE_DESTINATIONS`, and loopback destinations need local mode, `ALLOW_LOOPBACK_DESTINATIONS`, or a connection from the server machine itself.
- The build targets Chrome 111+, Firefox 121+, and Safari 16.2+. CI verifies Chromium and a Firefox subset; Safari is not covered by automated tests.

## Directory layout

```text
index.js           Server entry point (`npm start`)
package.json       Scripts, engines, and dependencies (package-lock.json pins them)
eslint.config.js   Lint configuration (`npm run lint`)
SECURITY.md        Security model and operator warnings
LICENSE            AGPL-3.0 license text
.gitignore         Ignored paths (node_modules/, OS/editor files)
.gitattributes     Line-ending and binary-file rules
public/            Shell pages and static files
  index.html       Launcher page
  container.html   Shell container page
  shell-ui.html    Shell user-interface page
  assets/js/       Scripts for the shell, UI, and internal pages (sources)
  assets/css/      Stylesheets (sources)
  assets/dist/     Per-page minified bundles built from the sources
  internal/        controller-host, new tab, history, bookmarks, downloads, settings, version, and error pages
  scramjet/        Vendored Scramjet / controller / libcurl (see vendor/scramjet/UPSTREAM.md)
src/server/        HTTP server and Wisp gateway
  pages/           Page registry, CSP, and HTML rewriting
  wisp/            Vendored Wisp server (see vendor/scramjet/UPSTREAM.md)
scripts/           Asset bundling, start:local, vendored-file checksum verification
test/              Unit / E2E / visual / a11y tests
  run-all.mjs      Test orchestrator (`npm test`)
  run-coverage.mjs Server/unit coverage run (report only)
  specs/           Spec files (server/, security/, static/, unit/ subdirectories)
  support/         Test harness, browser/shell helpers, traceability, visual checks
  visual/          Visual spec and baselines/ (PNG screenshots)
  a11y/            Accessibility scan spec
  fixtures/        Target site the proxy tests navigate to
  fonts/           Bundled test fonts (woff2) pinned for screenshots
  traceability.json  Requirement IDs the specs declare coverage of
  firefox-subset.txt The 21 spec files in the Firefox subset (one path substring per line)
vendor/scramjet/   Provenance and checksums of the vendored files
.github/workflows/ CI workflow (ci.yml)
.github/dependabot.yml Dependency update pull requests (npm and GitHub Actions)
```

## Development

Each page loads its minified script bundle (and stylesheet bundle, where it has styles) from `public/assets/dist/`, referenced by content hash (`?v=<hash>`); the UI page's script bundle is inlined into its HTML, and the controller-host page loads the vendored scripts (without a hash reference) before its bundle. The bundles are built from the sources under `public/assets/js/` and `public/assets/css/`; the per-page source lists live in `scripts/build-assets.mjs`, and the sources themselves are not served. A new source file must be added to a bundle list or the build fails; browser sources are classic scripts (no `import`/`export`). After changing a source, regenerate the bundles and commit the result:

```sh
npm run build       # Rebuild public/assets/dist/ and the pages' bundle references
```

Restart the server after changing bundles, pages, or vendored files (CSP hashes and static files are loaded at startup). Changing a vendored file also requires re-recording its checksum (see [vendor/scramjet/UPSTREAM.md](vendor/scramjet/UPSTREAM.md)).

```sh
npm ci                           # Development dependencies
npx playwright install chromium  # First-time setup for the E2E tests
npm test            # All tests (including Playwright E2E); verify:vendor runs first
npm run test:node   # Server, static and unit specs (no browser)
npm run lint        # eslint (bundles and vendored files are excluded)
npm run check       # lint + verify:vendor + test:node
npm run verify:vendor  # Verify vendored-file checksums
npm run audit       # npm audit: fail on moderate-or-higher advisories in any dependency, development ones included
```

A single spec file runs standalone, with its own servers: `node --test test/specs/newwindow-links.spec.mjs`. `node test/run-all.mjs <substring...>` runs the spec files whose paths contain any of the substrings. The full run executes spec files in parallel worker processes, each with its own app and fixture server pair. `node test/run-coverage.mjs` runs the server and unit specs with Node's built-in coverage and writes `test/reports/lcov.info` (report only, no thresholds; in CI a coverage failure does not fail the run).

| Test variable | Default | Meaning |
| --- | --- | --- |
| `YOROXY_TEST_JOBS` | `2` (capped by available parallelism) | Spec files run in parallel; `1` is fully serial. CI sets `4` |
| `YOROXY_TEST_SERIAL_FILES` | Unset | Comma-separated path substrings pinning spec files to a serial tail after the parallel batch |
| `YOROXY_TEST_BROWSER` | `chromium` | Browser engine for the E2E specs: `chromium` or `firefox` |
| `YOROXY_UPDATE_BASELINES` | Unset | `1` recaptures the visual baselines instead of comparing against them |
| `YOROXY_TEST_APP_PORT` / `YOROXY_TEST_FIXTURE_PORT` | Unset (free ports) | Pin the app / fixture server ports |
| `YOROXY_COVERAGE_FILE` | `test/reports/coverage.ndjson` | Where specs record the requirement IDs they covered; set by the traceability tests to a scratch file |
| `YOROXY_TRACEABILITY_STATIC_ONLY` | Unset | `1` limits the traceability report to its static checks; `test/run-all.mjs` sets it for filtered runs, which cannot cover every requirement |

CI (`.github/workflows/ci.yml`) runs on pushes to `main`, on pull requests, and weekly on a schedule, in four job definitions: lint, `verify:vendor`, and the server, static and unit specs on the oldest supported Node line and the newest LTS line, with report-only coverage on the oldest line; the full suite on Chromium, visual tests included; a Firefox subset of 21 spec files — the launcher and its standalone fallback, `window.open` handle modes, tab history, browser-chrome behaviour, page zoom, find in page, the Discord call to action, settings (appearance, search engines, storage fallback) and the internal pages, the English UI, address-bar resolution, and the six security specs (CSP, site permissions, reach paths, exposure, UI isolation, top isolation), the routes whose behaviour differs by engine; and `npm audit`, failing on moderate-or-higher advisories in any dependency. The weekly run executes every job, so a new advisory or a browser/Node change is noticed even in a week with no commits. No step is retried, so a flaky failure stays visible until its cause is fixed. The coverage report is uploaded whenever it is produced; test reports and failure artifacts are uploaded when a browser job fails or is cancelled, and failed tests are listed in the run summary when a summary was produced. Playwright's browser binaries are cached between runs, keyed by OS, browser, and `package-lock.json`. The workflow's actions are pinned by commit SHA, and Dependabot (`.github/dependabot.yml`) proposes npm and GitHub Actions updates as weekly pull requests, so every bump runs the full suite before it lands.

To run the Firefox subset locally, install the browser once and select the engine. The subset is the 21 spec files whose path substrings are listed in `test/firefox-subset.txt`, the same list CI passes:

```sh
npx playwright install firefox
YOROXY_TEST_BROWSER=firefox node test/run-all.mjs $(cat test/firefox-subset.txt)
```

The visual spec is not part of the Firefox subset. Visual tests compare screenshots against committed baselines (`test/visual/baselines/*.png`) with the fonts pinned to the bundled subsets under `test/fonts/`, so they do not depend on the host's installed fonts.

Recapture a baseline only for an intentional layout change: `YOROXY_UPDATE_BASELINES=1 node test/run-all.mjs layout.visual`, then review the new images before committing. A baseline no spec names any more fails the visual run; delete it with the screenshot that used it.

New specs declare the requirement IDs they cover, and `test/traceability.json` records the requirement set; a full run reports any requirement with no passing test.

## License

AGPL-3.0-only (see `LICENSE`). The vendored files carry their own licenses — see [vendor/scramjet/UPSTREAM.md](vendor/scramjet/UPSTREAM.md). The bundled test fonts are under the DejaVu license (`test/fonts/LICENSE-DejaVu.txt`); the npm dependencies (`ws`, `ipaddr.js`, and the development dependencies) carry their own licenses in their packages.
