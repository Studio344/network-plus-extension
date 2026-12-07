# Architecture

Implementation notes for Network+ for DevTools. The [README](../README.md) covers what the panel does; this document covers how it behaves under load and why the structure is shaped the way it is.

## Composition

```
Microsoft Edge DevTools
└── devtools.html          registers the panel via chrome.devtools.panels.create()
    └── panel.html         panel UI (toolbar, table, detail sidebar, status bar, dialogs)
        ├── panel.js       all logic (single IIFE, 17 numbered sections)
        ├── panel.css      System / Dark / Light themes via CSS custom properties
        └── vendor/fflate.js  vendored zip codec for SAZ import and packaging (sha256-pinned)
launcher.{html,js,css}     icon popup and live recording setup
background.js              handles undocked window minimization
```

- **DevTools panel extension.** Requests are captured through `chrome.devtools.network.onRequestFinished` (the `chrome.*` namespace of the Edge extension API).
- **No ES modules.** DevTools panel pages do not support `<script type="module">`, so the panel uses a single-file IIFE. This is a platform constraint; `import` / `export` cannot be introduced without a bundler, and the project deliberately has none.
- **Buildless.** Files are loaded into Edge exactly as they are checked in. `npm run extension:package` archives an explicit allowlist of runtime files without transforming code.

## Rendering pipeline

- When there is no sort (or an ascending sort by ID) and no column filter is active, newly captured rows are appended once per `requestAnimationFrame` in a `DocumentFragment`. Existing rows are not re-created. A search keyword does not stop this: the new rows are painted with their matches, and **Matches only** appends only the ones that match.
- The conditions are re-checked when the frame commits. If the sort, filter, or search changed since the last full render, rendering falls back to a full, safe redraw. Row IDs prevent duplicates when another render finished first.
- Each search refresh keeps its answer for a row while the fields the search reads (URL, status, failure, headers, request body, response body) hold the same values, so a frame searches only new or changed rows. A body, an eviction or an in-place update of a receiving row that arrives after the row was painted repaints only rows whose matches changed, and the whole grid only when **Matches only** has to show or hide a row. A released body leaves the search memo at once. The per-keyword counts are written into the existing keyword rows instead of rebuilding them.
- Normal selection, arrow-key selection, and <kbd>Ctrl</kbd>/<kbd>⌘</kbd> toggling replace only the affected rows. Operations that affect many rows, such as range selection or deletion, use the full redraw path.
- The optional per-domain summary strip is a sibling element above the workbench, never rows inside the grid's `tbody` — the flat-tbody invariants (zebra striping, roving tabindex, sibling walks, keyboard ordering) stay untouched. It refreshes from a `updateTableSummary` hook that every full render and both incremental-append exits already call, recomputing a pure `computeDomainSummary` fold over the filtered rows; a signature compare (aggregates plus the pressed-filter state) skips the DOM rebuild when nothing changed, so streaming appends never churn its focus or scroll. Clicking an entry writes the same `multiText` domain rules the Filters popup and the row context menu share. The visibility flag persists per page as `networkPlus.domainSummary.v1`.

## Retention and the body cache

- Request rows are unlimited by default and can be capped to the newest 100 to 100,000 in the Settings dialog. Live capture, HAR import, and SAZ import share the same retention decision, and row IDs stay monotonically increasing across deletion, `Clear`, and import.
- `Clear` resets the display and working state immediately, and for 10 seconds the status bar offers **Undo clear** to restore rows, filters, search, selection, details, sort order, and recording state. Held rows still count against the request limit and the 32 MiB body cache; if new traffic reaches a limit, the oldest held rows are released first.
- When a limit is exceeded, the oldest rows are removed as a batch, and filter results, focus, single and multiple selection, search matches, pending incremental renders, DOM rows, the detail pane, and statistics are reconciled at the same time.
- The response body cache holds 1 MiB per body and 32 MiB in total. At the total limit, the least recently accessed bodies are evicted while their rows are kept.
- Bodies larger than 1 MiB are omitted rather than stored partially. Detail views, search, and HAR never present omitted, evicted, or unavailable bodies as complete data.
- Base64 bodies are decoded with the charset declared by the response's `Content-Type` header (unknown labels fall back to UTF-8), and SAZ imports split header from body at byte level before decoding, so non-UTF-8 bodies render without mojibake.
- An evicted body can be fetched again when the detail view is opened, as long as the DevTools source is still available. HAR export resolves missing bodies through a small fixed worker pool (four, matching the prefetch background budget), so a large uncached export neither serializes thousands of round-trips nor spikes in-flight body memory without bound.
- A validated HAR entry keeps the byte span of its original UTF-8 data while the selected source file is available. Body reads and full-payload search use that span. The browser still bounds preview reads and checks the source size before a pop-out uses its original file. Search tracks the reasons for skipped bodies so zero matches can be interpreted alongside coverage.
- The status bar continuously shows body cache usage; the active retention policy and the cumulative counts of evicted rows, omitted bodies, evicted bodies, and omitted previews live in its tooltip, and the limit itself is edited in the Settings dialog.
- If stored settings are invalid or cannot be read or written, Network+ falls back to defaults and reports the reason in the retention or operation status.

These are limits on request rows, import staging, and the shared response-body cache. They are not an absolute memory ceiling for the extension as a whole, which also holds each retained row's URL, headers, `requestPostData`, and DevTools request object.

## Pending requests

While recording with the DevTools panel visible or a compatible pop-out connected, the host samples the DevTools HAR every second. A request awaiting a response shows **Pending**. Once its response headers arrive, the row shows the status code, is colored and filtered by it, and refreshes its duration and size until the finished event, repainting only that row. A dot after its status code marks it as unfinished, and like the DevTools Time column its Duration cell reads **receiving** with the time so far in the tooltip; the dot stays when a narrow grid hides Duration. The search note counts its body as still arriving, not pending. A fetch whose body the page never reads is never finished by DevTools, so it stays in this receiving state and its body says why. A uniquely matched completion updates the same row by start time, method and URL. The finished event remains authoritative. Very short requests can finish between samples. Event streams are left to stream capture.

Each key that already has a row or a finished event stays accounted until it leaves the HAR, so finished, evicted or cleared requests never return as receiving rows. Keys shared by several entries are never added. Responses that arrived while recording was paused or replaced by the sample, or that started before Clear, are not added. A receiving row held for Undo keeps updating and comes back with Undo. When the page navigates or DevTools drops the entry, a receiving row stays as a finished row whose body is unavailable, and a late finished event still completes it unless another entry now shares its key. The pop-out shows and updates the same rows. Sorting and filters see a growing size or duration at the next full repaint.

DevTools loads the panel only when its tab is first shown, so requests that finished earlier never reach the finished event. The first sample adds the requests DevTools had already recorded, once, and the status bar says how many. WebSockets, event streams and requests still awaiting a response are left out. A seeded request that was still receiving its body is completed in the same row when its finished event arrives.

## Failed requests

DevTools records the network error of a failed request, such as `net::ERR_CONNECTION_REFUSED`, in `response._error`. Such a row shows **Failed**, or **Canceled** for `net::ERR_ABORTED`. It is colored as an error, filtered under **Other**, and counted as an error in the overview and the hosts summary. Copies and the comparison name the failure, and request search matches the error. The CSV copy keeps only the numeric status. A CORS block keeps the status code the server sent. The cell title and the details show that code beside the error. DevTools returns no body for a failed request, so none is read, and the body says that the request failed. HAR export and import and the pop-out keep the error. Sanitized HAR keeps it only when it is a `net::ERR_*` code.

## Responses served without the network

Chrome's HAR sets `_fromCache` to `memory` or `disk` on a response that was served from a cache with nothing transferred, and `response._fetchedViaServiceWorker` on a response a service worker answered. The Size column then shows a short tag (**memory**, **disk** or **SW**) in place of the byte count, with the full wording in its tooltip, and the details summary names the source beside the body size. As in DevTools, memory cache wins over service worker, and service worker over disk cache. Sorting by Size puts these rows before the transferred ones. The status bar's transferred and selected totals leave them out; a request the service worker sent itself has its own row and is counted there. Copies and the comparison add the source to the size. HAR export and import, sanitized HAR and the pop-out keep Chrome's two fields, and only their exact values.

## Navigation

A navigation never clears the table. DevTools forgets every request it has handed to extensions whenever the inspected URL changes, including a `history.pushState`, `replaceState` or fragment change that keeps the page, and the requests of a new document that finished before DevTools reported the navigation. `getContent()` then returns nothing for them, so a body Network+ had not read yet is marked as navigated away and counted in the status bar.

Network+ then reads the page resources DevTools still holds, also for a body whose read was already under way and failed after the change. They keep only the latest finished request for each URL, so a marked body is read back only when the HAR, read both before and after the body, lists one request for that URL with the row's method and start time, and the body has the size DevTools recorded for the row. A URL requested more than once or again while its body is read, a body of another size or over 1 MiB, and a request DevTools cleared with the previous document stay unavailable. The status bar then counts only the bodies still missing, unless another status has replaced it. A body read back is held until the response cache takes it, so a later URL change keeps it, and Clear does not stop the read-back for rows Undo can restore. The pop-out reads the same bodies through the host.

## Pop-out mirror

- The 🪟 button opens `panel.html?view=window&src=<tabId>` as a normal browser tab. The DevTools panel (host) connects to it over a `chrome.runtime` port named `networkplus-mirror:<tabId>`; the tab (viewer) only listens.
- Protocol v2: rows stream as they are captured, a one-second sync heartbeat carries row count, max id, and a control payload (paused, retention, undo availability, stream-capture state, minimize outcome); any count/id mismatch makes the viewer request a full chunked snapshot. Response bodies travel only on demand.
- Live WebSocket and SSE rows carry a revision. The host publishes each changed row once per drain, and the viewer reconciles newer revisions in place, including from a reconnect snapshot. A changed revision invalidates the viewer's cached response transcript.
- The viewer's toolbar is a remote control: a document-level capture listener turns its buttons into commands (pause, clear, undo, retention, stream toggle, resend), import files travel as bounded base64 chunks (each chunk is decoded separately, and the final byte count must match the declared size), and the host executes every command through its own controls so guards and undo snapshots behave like local clicks. Commands time out (30 s; import results 120 s) rather than hanging.
- A mirror tab that outlives its DevTools session is adopted back: the reopened host briefly probes the port at startup and a surviving tab resyncs instead of stranding; clicking 🪟 while adopted points at the existing tab. Theme and language changes propagate live between both pages via `chrome.storage.onChanged`.
- The toolbar opens the bundled launcher. The saved-file action opens the offline workspace. The live guide describes how to open Network+ in DevTools and then navigate to the site to record in the same tab.
- The same worker asks `chrome.windows` (permissionless) to minimize an undocked DevTools window when the pop-out opens; a docked session stays put and the viewer explains the one-time undock in a dialog.

## Settings and language

- The 🎛️ Settings dialog gathers language, theme, density, and capture retention. Its sections sit in three groups (`.settings-body` and `.settings-column`: Language and Theme, Density and SSE, Retention) that take no box in a tall panel. Below 840px tall, which the one-column dialog needs with the SSE section in Japanese, the title and Close share a top row that stays in view while the sections scroll under it; when the panel is also at least 720px wide the groups become three columns, so a bottom-docked 272px panel shows the whole dialog. The language preference (`networkPlus.lang`) localizes explanatory text only through the `UI_TEXT` dictionary; control labels stay English by design. Language, theme, and density persist through `chrome.storage.local` with a localStorage fallback.
- Density (`networkPlus.density`: `auto`, `standard`, `compact`; anything else reads as `auto`) sets `html[data-density="compact"]` when it is Compact, or when it is Auto and `(max-height: 360px)` matches — DevTools docked at the bottom usually gives the panel 250–350px. A `matchMedia` change listener re-resolves Auto as the panel is resized, and `chrome.storage.onChanged` keeps the panel and the mirror tab on the same choice. Compact trims vertical padding in the toolbars, search panel, status bar, header, and rows; every control keeps a 24px target and nothing is hidden or reordered. The open search panel is a size container: when it is at least 980px wide its footer controls sit beside the keyword rows on one line, so the switch follows the panel's width, never the length of the note. `toggleSearchPanel` clears the inline display when it shows the panel so the stylesheet decides it.
- Three mechanisms feed from that one dictionary: `data-i18n` swaps element text, `data-i18n-title` swaps static tooltips (titles that JavaScript rewrites — pause, undo, retention — deliberately stay English), and `uiText(key)` resolves strings the panel composes in JavaScript (empty states, the timing-phase guide, body-unavailability notices). A rendered empty state re-renders in place on a language change.
- Fixed body-unavailability reasons are stored on rows in canonical English — they travel over the mirror port and into exports unchanged — and translate only at render time through `localizeBodyReason`. A contract test requires every `data-i18n`, `data-i18n-title`, and `uiText()` key to resolve to a complete English+Japanese dictionary entry.

## Import validation

- Import accepts `.har` and Fiddler SAZ (`.saz`) only. HAR has no fixed file size limit in DevTools or the mirror. HAR is decoded in chunks and validated through EOF before replacing the capture. Each entry is parsed separately and staged response bodies use the same cache budgets. Large mirror HARs use one acknowledged chunk at a time. Individual entries and retained row metadata still depend on browser resources. SAZ archives are limited to 32 MiB per file, 20,000 entries, 4 MiB per expanded entry, and 64 MiB expanded in total.
- HAR round-trips preserve ordered form parameters, request base64 encoding, and decoded response size/compression separately from transferred body size. Unreported decoded sizes remain `-1` rather than a declared zero; request-size fallbacks count UTF-8 or decoded base64 bytes. Sanitized HAR keeps the captured numeric metrics, redacts parameter values, and drops upload filenames and comments.
- SAZ treats only `raw/<number>_[csm].(txt|xml)` as a candidate, and an HTTP session requires a complete `_c.txt` and `_s.txt` pair.
- HAR validates the `log.entries` array and every request and response object, normalizing strings, headers, and post data into safe types. In bounded mode, staging retains only the newest rows up to the configured limit.
- SAZ uses fflate streaming inflation, which is compatible with the extension CSP, yielding to the event loop every 16 KiB input chunk and at most every 4 entries. Limits are checked per entry, and only complete retained sessions become rows.
- Import is atomic: the current capture is replaced only after staging succeeds. Malformed input, JSON or HTTP parse failures, unsupported compression, exceeded limits, and inflation failures all leave existing rows, selection, recording state, and the detail view untouched. The import control is disabled while an import runs, and the same file can be selected again afterward.

## Request resend

A resend originates from a DevTools row or its connected mirror. The click handler requests optional scripting and site access for the reviewed same-origin URL. The host checks the active tab through the DevTools session, verifies its origin without passing request data to it, then sends through the extension’s isolated context in that document. If permission, origin, or the document check fails, no request is attempted. The host reports the result after a response is available or the browser reports a failure. Redirects are blocked.

## Outbound data safety

The clipboard and HAR downloads are the only outbound surfaces, and sanitized output is always the default. Full output is never the default and is always labelled as unsanitized where it is offered; a confirmed full output applies to that one action and is never saved as a setting or default. The full policy — URL, header, cookie, and body handling, fail-closed behavior, and the `Copy safe support summary` allowlist — is documented in [privacy.md](privacy.md) and summarized in the [README](../README.md#data-safety).

## UI stability rules

- Switching between `Recording` and `Paused` must not cause a layout jump: the toolbar indicator always reserves its height. Implementation rule — `.topbar` always carries a `border-top` (transparent is fine) and only its color changes while recording.
- At 800 px and below (DevTools docked on the right) the toolbar wraps onto more rows, its two groups flowing as one sequence of controls (`display:contents` on `.left` and `.right`), so every action stays in view in the same order. Wider than that it keeps one row, and where it does not fit (801 px up to about 1,250 px) only the toolbar scrolls horizontally, so the table and detail panel keep their horizontal position.
- At 800 px and below, the request list stacks above the detail panel, and the main divider switches its orientation, cursor, and ARIA role to a horizontal separator. Until a request is selected, the detail panel and the divider are hidden and the list takes the whole height (`.content.details-empty`, set with the inspector's empty state); selecting a request opens the panel below and keeps the row in view, and if the panel hides with focus inside, focus moves to the grid. Closing a comparison leaves the panel empty even though the selection stays, so a later repaint (a finished body, a stream frame, a language change) does not bring that request back or reopen the stacked panel.
- The stacked panel opens with the list at 45% and the details at 55% of the workbench. Dragging the divider, or moving it with the keyboard, stores the list's share in `networkPlus.stackedSplit.v1` (localStorage, a whole percent from 1 to 99; anything else reads as the default); it is restored when the panel stacks again and still clamped so the details keep 160 px and the list 120 px. The side-by-side details width (`networkPlus.detailsWidth.v1`) is stored apart, so a drag in one layout never changes the other.
- Filter, column, context, search-scope, and search-color popups stay at least 8 px away from the viewport edge and scroll internally instead of overflowing it.
