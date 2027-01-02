# Changelog

All notable changes to Network+ for DevTools. Versions follow [Semantic Versioning](https://semver.org/); `version` is bumped once per release rather than per commit. Published builds are listed under [GitHub Releases](https://github.com/Studio344/network-plus-extension/releases).

## Unreleased

- No changes have been recorded since v1.29.0.

## v1.29.0 - 2027-01-02

- ✨ **Write a review** — The toolbar menu of a copy installed from a store links to its reviews there, beside Report a problem. Nothing is counted or offered in return.
- 🐛 **Real transfer size** — Size and the transferred totals show what the network carried, headers included, as DevTools does. HTTP/2 and HTTP/3 showed the decompressed size.
- ✨ **HAR files as they arrive** — Import opens a HAR that is zipped, gzip-compressed, named .json or saved as UTF-16, and says why when a ZIP cannot be used.
- 🐛 **Connection time from Firefox** — Timing shows the connect time a Firefox or mitmproxy HAR reports, instead of 0 ms and an unaccounted part.
- 🐛 **More HAR files open whole** — A form saved as parameters alone shows its request body, and a WebSocket session of over 13,000 messages no longer stops the import.
- ⚡ **Smoother search in a large capture** — With Matches only off, the panel no longer freezes for about a quarter of a second when a search of a million requests shows its result.
- 🐛 **Typing during a large search** — A keyword edited while a large capture is being searched is searched once, so Next match no longer skips a press right after the result.
- 📝 **Network+ Web accuracy** — The pages now say which bodies a sanitized export keeps, the 4 MiB limit per SAZ message, and the confirmations in the team edition form.

## v1.28.0 - 2027-01-01

- 🐛 **Clicks during capture** — A click on a request is no longer lost when the list repaints before the button is released, as it does for each new request in a sorted list.
- 🐛 **SAZ edge cases** — Import reads LF-only headers, the charset an XML body declares, redirect targets for HAR export, and spaces inside a URL as the archive holds them.

## v1.27.0 - 2027-01-01

- ⚡ **Search in a million requests** — A search, and each edit of it, now takes about one second, 40% less than before; sorting such a list takes half the time.
- 🐛 **Fewer wrong causes** — The diagnosis no longer names a sign-in check by a signed-out visitor or an answer held on purpose, and names the sign-in error behind a failed callback.
- ⚡ **Search start in a large import** — Each search of a very large imported HAR plans its file reads in half the time, so its result comes a little sooner.
- 🔧 **Faster test runs** — `npm test` takes about half the time on a Mac with 12 cores, and fails when more than three cases pass only on a second run.
- 🔒 **Random tokens in one letter case** — Sanitized output now recognizes most of the tokens that passed for words, also inside a sentence, under a label or as an object key.

## v1.26.0 - 2026-12-31

- ⚡ **Search in a large import** — Search across a very large imported HAR finishes about 30% sooner: the import notes where each body lies, so the search reads those bytes directly.
- ✨ **Sign-in flow causes** — The diagnosis names a sign-in or token request that the identity provider refused (OAuth, OpenID Connect, SAML), a missing scope, and a request for a stronger sign-in.
- ✨ **More named causes** — A request too large for the server (413, 414, 431), Firefox error codes in an imported HAR, and two more CORS blocks now get a likely cause.
- 🐛 **Sign-in loop** — Repeated redirects to a sign-in page are called a loop only when a request also comes back from it.
- ✨ **Network+ Web guides and sample** — Add HAR viewer, HAR sanitizer and SAZ viewer pages in English and Japanese, a built-in sample capture, and store links beside the drop area.
- ✨ **Team edition interest** — Network+ Web has a page about a team edition for support desks that is only under consideration, with a public GitHub form to register interest.
- 📝 **Support links** — Network+ Web and the store listing drafts now link to GitHub Sponsors and Gumroad Coffee, and say that every feature is free.

## v1.25.0 - 2026-12-30

- ⚡ **Search in a large import** — Search across a very large imported HAR finishes about a third sooner: bodies left in the file are read on several threads while the list is searched.
- 🔒 **Tokens under plain fields** — Sanitized output now redacts more one-case random tokens that fill a neutral JSON field or URL path segment, and all of a base64 secret split by + or /.

## v1.24.0 - 2026-12-29

- ⚡ **Large HAR import** — Importing a large HAR is up to a third faster: an entry that arrives whole is read once instead of twice, and plain URLs are split without parsing each one.
- 🐛 **Sign-in handshakes** — A proxy 407 or a Basic or Digest 401 that the same request then gets past is no longer named as a cause, as with Windows sign-in.
- 🐛 **Sign-out redirects** — A redirect to the sign-out page of an identity provider is no longer read as an expired session.
- 🐛 **Unanswered requests** — A long wait is named as a slow server only when an answer arrived.
- 🐛 **Cut-off bodies and CORS** — A body that ended early is named as a dropped connection, and an allowed origin with a trailing slash as a CORS block.

## v1.23.0 - 2026-12-28

- 🔧 **Panel spacing** — Filters, search, details and the status bar now share one side margin, and dialog buttons are the same height.
- 🐛 **Body toolbar labels** — Copy labels now shrink to icons whenever the toolbar needs a second row, also when the view picker wraps with them.
- 🐛 **Small text and targets** — Text that was 10px, such as the support notes and timeline times, is now 11px, and pane search, view and export scope controls are at least 24px tall.
- 🔧 **Network+ Web layout** — Clearer heading sizes, rules that end where the text does, and 44px buttons and links on phones.
- 🐛 **Compressed SAZ bodies** — Bodies that Fiddler saved gzip- or deflate-compressed or chunked now import as readable text, with the transfer size and the content size kept apart.
- 🐛 **Binary SAZ bodies** — Images and other non-text bodies in a SAZ now keep their exact bytes, as in a HAR, instead of importing as garbled text.
- 🔒 **Random tokens** — Sanitized output now also redacts random tokens that read almost like words: lower-case letters, capitals with hardly a digit and short mixed-case ones.

## v1.22.0 - 2026-12-25

- ✨ **Fiddler SAZ times** — Show the start time, duration and timing phases Fiddler recorded for each imported session, instead of unknown times.
- 🐛 **One-sided SAZ sessions** — Keep sessions that have only a request or only a response, such as aborted requests, instead of dropping them or failing the import.
- 🔒 **Sanitized output** — Redacts tokens, API keys, card numbers and random secrets by shape in URL paths, JSON bodies and every copy; keeps error codes, request IDs and api-version.
- 🔒 **Nameless values** — Sanitized copies, CSV and HAR now redact a URL query value that has no name and a JSON body sent as a form, instead of keeping them as field names.
- 🔒 **Lower-case tokens** — Sanitized output now redacts more random tokens written in letters of one case only, which could pass for words under a neutral JSON key, in an array or in a URL path.
- ✨ **Likely cause in the details** — Name the likely cause of a failed or slow request, such as DNS, TLS, proxy, CORS, sign-in, timeout or 5xx, with its evidence and a next step.
- ✨ **More kept on import** — Keep the initiator, resource type and redirect target of a HAR.
- ✨ **Network+ Web** — Add a web build of the panel that opens HAR, SAZ and Playwright trace files in the browser without uploading them; not published yet.
- 🔧 **Type checking** — Check the scripts with TypeScript to catch mistakes such as a copy that skips redaction; nothing that runs has changed.
- 🐛 **Find in a body** — Ctrl/Cmd+F after clicking inside a Body or Raw pane now searches that pane instead of opening request search.
  - Why: a click on body text left focus on the page, so the shortcut could not tell which pane was in use.
- ⚡ **Large captures** — Open, scroll, search and sort HAR files of about 1 GB or a million requests; a file of 50,000 requests could be refused before.
  - Why: the page held every row at once, and an import could keep no more than 256 MiB of request data.

## v1.21.0 - 2026-12-08

- 🐛 **Requests before opening** — Show the requests DevTools recorded before the Network+ tab was first opened.
- 🐛 **Startup status** — Stop announcing the stored language and theme each time the panel opens.
- 🐛 **Unfinished responses** — List responses DevTools has not finished, including fetches whose body the page never reads, and finish them in place.
- 🐛 **Failed requests** — Show refused, CORS-blocked and canceled requests as Failed or Canceled with their network error, not as status 0 or 200.
- ⚡ **Search while streaming** — Keep the panel responsive with a search keyword active as traffic and response bodies arrive.
- 🐛 **Bodies after URL changes** — Keep response bodies readable when a page changes its URL with pushState or opens a new page before DevTools reports it.
- 🐛 **Sorted column header** — Keep the header of the sorted column pinned at the top of the grid with the others while the rows scroll.
- ✨ **Cache and service worker responses** — Mark responses served from the memory cache, disk cache or a service worker, and leave them out of the transferred total.
- ✨ **SSE over fetch** — Record event streams that pages read with fetch, such as chat replies, as SSE rows while they are still open.
- ✨ **Panel density** — Tighten the toolbars, search panel and rows automatically when the panel is 360 px tall or less, or choose Auto, Standard or Compact in Settings.
- 🐛 **Search note wording** — Read one match or body in the singular, and show the note beside the search keywords in Japanese, even when the language changes mid-search.
- 🐛 **Receiving rows** — Mark a response still arriving with a dot by its status code and receiving in the Duration column, and count it apart from pending ones in the search note.
- 🐛 **Settings in a short panel** — Keep Close in view and show the sections in columns when DevTools is docked at the bottom, so Settings opens without scrolling.
- 🔧 **Stacked list height** — With DevTools docked on the right, let the request list take the whole height until a request is selected, then open the details below it.
- 🔧 **Stacked split** — Open the details at 55% of a stacked panel and keep a height dragged with the divider for next time.
- 🔧 **Narrow toolbar** — In a narrow, tall panel such as DevTools docked on the right, wrap the toolbar so every button is visible without scrolling.
- ✨ **Search inside the details** — Highlight request search keywords in every detail tab, mark the tabs that contain them, and step through matches from the header.
- ✨ **WebSocket message matches** — Highlight the searched text in message previews and payloads, and jump to it when stepping between messages.
- 🔧 **Store submission** — Publish Release now submits each new release to both stores, or uploads drafts when store images changed.
- 📝 **README tour** — Refresh the banner and animated demo, and surface install links and first steps in English and Japanese.
- 🔧 **Repository links** — Point package, README, issue templates, privacy policy, store docs, and release scripts at the Studio344 repository.
- 🔧 **Release safety** — Test the merged commit before publishing, skip versions already live on Edge, and submit to Chrome even when Edge fails.
- 🐛 **WebSocket sent messages** — Keep sent messages such as chat prompts in Messages and its search after long streamed replies.
- 🐛 **Streams in single-page apps** — Keep WebSocket and SSE rows open and recording when a page changes its URL without loading a new page.
- 🐛 **Copy as cURL, fetch and PowerShell** — Leave out HTTP/2 pseudo-headers and the headers each tool sets itself, so copies of HTTP/2 requests run as they are.
- 🐛 **Auto-scroll** — Keep following new requests while Auto-scroll is on, even after in-flight or stream rows grew the list below the view.
- 🔧 **Unlimited retention** — Drop the red memory warning from Settings; unlimited stays the default and response-body limits still apply.
- ✨ **SSE by default** — Record EventSource and fetch event streams from DevTools' own record, with no setting, page change or reload.
- 🔧 **Request order** — Number requests in the order they started, and show new ones within a quarter second while traffic flows.
- 🐛 **Message times** — Show WebSocket and SSE message times in local time, the same as the Start column.
- 🔧 **Stream durations** — Leave WebSocket and SSE durations uncolored, since they show how long a stream stayed open.
- 🐛 **Duration summary** — Take the footer's average, minimum and maximum over finished requests only, and show a dash when none has finished.
- 🐛 **Export scope counts** — Keep each request count beside its scope label in the export dialog.
- 🔧 **Focused row** — Draw keyboard focus as a dashed outline inside the row, so a focused row no longer looks selected.
- 🔧 **Side-by-side list width** — With the details beside the list, let the list take the whole width until a request is selected, then open the details.

## v1.20.0 - 2026-11-19

- ⚡ **HAR body access** — Read indexed entries directly, search across list filters, and explain which response bodies search could not inspect.
- 🐛 **Response body failures** — Filter failed body reads and explain why retry is unavailable.
- ✨ **Timeline zoom** — Show selected ranges in elapsed time and zoom in without changing the active filter.
- 🔧 **Store artwork** — Use the current logo and show timeline and WebSocket search in the listing screenshots.

## v1.19.1 - 2026-11-18

- 🐛 **Response body retry** — Mark requests whose body could not be read, show the reason and retry action, and clear the notice after recovery.

## v1.19.0 - 2026-11-18

- ✨ **WebSocket Messages** — See sent and received messages in time order, expand syntax-colored JSON previews, and open or save long captured messages.
- 🐛 **Live WebSocket capture** — Show DevTools frames on the connection row, including startup traffic, and offer a reload to start recording an existing page.
- 🐛 **First WebSocket exchange** — When stream capture is first enabled, show the current page’s initial sent and received messages that DevTools already recorded.
- 🔧 **WebSocket recording** — Start capture by default in a live DevTools session, remember an explicit Off choice, and keep SSE opt-in.
- 🐛 **Framed WebSocket JSON** — Indent and color JSON in SignalR records and legacy Socket.IO packets while preserving the captured payload.
- 🐛 **WebSocket Unicode** — Show escaped emoji and printable Unicode in JSON, with search for both spellings and original bytes on save.
- ✨ **WebSocket filters** — Isolate WebSocket requests from the toolbar and search recorded messages by text and direction.
- 🔧 **Theme colors** — Use charcoal and amber across the dark panel, toolbar menu, and live guide, and refine control and selection contrast in Light.
- ⚡ **Large payloads** — Limit large Body and Raw previews to 16 KiB and offer local saves for complete available HTTP bodies and WebSocket text.
- 🐛 **Search beyond previews** — Find available hidden text in HTTP bodies, Raw views, and WebSocket messages without expanding large payloads.
- ✨ **Request triage** — Filter by HTTP error family, pending requests, or exact host, remove active conditions, and open two-request comparison from the list.
- 🐛 **Status filters** — Apply the first checkbox change immediately and include status codes observed in the capture.
- 🔧 **Column filters** — Align status checkboxes, label each status family with color, and keep the active count and headings readable in narrow DevTools.
- ✨ **Bulk status selection** — Select or clear all codes within one status family while leaving the other families unchanged.
- 🔧 **HTTP status filters** — Put all status families and their counts in the request toolbar, leaving timing and transfer details in the footer.
- 🔧 **Compact list** — Keep Search, Filters, and request paths reachable in narrow panes, and mark selected details outside the current filter.
- ✨ **Traffic timeline** — See overlapping requests as horizontal bars, drag the time ruler to filter traffic, and locate error peaks and slow requests.
- 🔧 **Timeline scrolling** — Scroll through the request waterfall with a fixed time ruler and only nearby rows drawn.
- 🔧 **Dark theme reading contrast** — Use quiet supporting text and vivid, distinct colors for traffic status and timing.

## v1.18.0 - 2026-11-17

- ✨ **Bug reports** — open a form from the toolbar with Network+, browser, and OS details filled in, and describe the problem in one field.
- 🔧 **Toolbar menu** — make both actions look clearly clickable, add a shared language selector, and refresh the Network+ icon.
- 🔧 **Launcher design** — add the coffee otter to the icon menu, distinguish both actions by color, and illustrate the live guide's request flow.
- 🔧 **Live recording guide** — enlarge the instructions and show DevTools shortcuts with a Japanese and English language switch.
- ✨ **Network+ launcher** — open HAR/SAZ or prepare live recording from the same icon, then open the site to record in the same tab.
- 🔧 **Support** — refresh the dialog and localized actions, and animate a coffee-cup otter in the toolbar.
- 🐛 **DevTools redraw** — resume capture repainting when a minimized window becomes visible, even if its queued animation frame is delayed.
- 🔧 **Optional support** — link to Gumroad Coffee for one-time contributions.
- 🔒 **Safer sharing and replay** — fix URL and header redaction, quote PowerShell literals safely, and isolate same-origin resend from page scripts.
- 🐛 **Pop-out pending requests** — keep response-waiting rows timely when the DevTools host is minimized.
- 🐛 **Stream capture** — keep resolved URLs, terminal SSE states, named events, and actual WebSocket frame types.
- 🔒 **Bounded capture processing** — limit HAR parser, stream, and JWT memory or CPU use and write HAR exports incrementally.
- 🐛 **Keyboard and localization** — allow traversal of filter and column forms and localize capture status messages.
- 🔒 **Chrome store setup** — prompt for OAuth secrets without echo.

- 🔧 **Store submissions** — use the current Chrome Web Store API and capture separate review receipts for each store.

## v1.17.0 - 2026-11-15

- 🐛 **Live capture display** — refresh visible request rows, pending responses, and search results when the browser delays a render frame.
- 🐛 **Export keyboard focus** — restore focus to the invoking control immediately when the export dialog closes.
- 🐛 **Live stream HAR export** — keep each stream entry’s captured body, sizes, and WebSocket frames from the same revision.
- 🐛 **Stream mirroring** — update WebSocket and SSE rows in place and reconcile connection state when the pop-out reconnects.
- 🐛 **WebSocket capture** — omit sent-frame records when the browser’s `send()` throws.
- 🐛 **Import status** — show HAR and SAZ import progress and request counts in the selected language.
- ⚡ **Body and Raw search** — bound highlight planning and count collapsed matches without building a list of every match.
- 🐛 **HAR round-trip** — preserve form parameters, request encoding, and distinct response byte counts and compression.
- 🐛 **Import notices** — localize Japanese failure reasons and retention notices while preserving diagnostic and capture data.

- 🐛 **Pop-out HAR export** — preserve captured WebSocket frames in full exports and report omitted frames in sanitized exports.
- 🐛 **Comparison body notices** — show request and response body availability in the selected language.
- ⚡ **Large HAR import** — stream entries and pace pop-out transfers to avoid loading the entire file as one string.
- ✨ **Pending requests** — show requests waiting for a response in DevTools and the pop-out, then update the same row on completion.
- ✨ **Offline workspace** — open saved captures from the browser’s extension menu, including from New Tab.
- 🐛 **Visible requests** — keep keyboard navigation, range selection, and status summaries aligned with displayed search results.
- 🔒 **Preview and resend privacy** — block captured HTML from loading external content and omit cookies when resend cookies are off.
- 🔒 **Spreadsheet export** — keep untrusted CSV text from being interpreted as a formula.

- 🔧 **HAR import** — remove fixed file size limits in DevTools and the pop-out mirror.

- 🐛 **Pane search reset** — clear invalid-regex feedback when closing Body or Raw search, including its accessible error state.

- 📝 **Release evidence** — record the published v1.16.0 ZIP, freshly downloaded and byte-compared with a reviewed UTC build.

## v1.16.0 - 2026-10-12

- 📝 **Store kits** — refresh four synthetic screenshots and pin the reproducible v1.16.0 archive for both store submissions.
- 🐛 **Query comparison** — keep case-distinct parameter names separate while pairing repeated exact names in order.
- 🐛 **Language setting** — name its selector from the existing translated heading while retaining separate help text.
- 🔧 **Request count indicator** — frame the request total with the existing list icon, aligned spacing, and a full count tooltip.
- 🐛 **Status summary chips** — align active and zero-count indicators and reuse framed Query/Cookies badges for class counts.
- ✨ **Inspector status indicator** — add a 5px semantic-color dot before 3xx, 4xx, and 5xx response status text in the details summary.
- 🔧 **Pane search mode** — show Body and Raw search controls only after Ctrl/Cmd+F, with localized close and predictable reset behavior.
- 🔧 **Inspector-first workbench** — flatten the toolbar and grid chrome while prioritizing aligned details, live timing evidence, and readable response previews at the same row density.

## v1.15.0 - 2026-10-06

- 🔧 **Inspector tab signals** — frame Query and Cookies counts with distinct nonzero and empty colors; mark an uncounted empty Body with a dashed badge.
- 🐛 **Body/Raw regex errors** — show localized inline feedback linked to each pane input instead of reporting No matches for malformed searches.
- 🐛 **Deep-search regex** — keep malformed keywords editable but unapplied, preserving valid matches with accessible inline errors.
- 🔧 **Pane-local search (#35)** — Headers, Query and Cookies lost pane-local search; only Request/Response Body and Raw retain it, even when Body is empty. Query copy remains.
- 🔧 **Server done by default** — show it beside Client start; v4 visibility resets once, retaining order/width, then manual hide choices persist.
- 🐛 **Column regex filters** — show accessible inline errors and leave malformed patterns unapplied without hiding captured requests.
- 🐛 **HAR body sizes** — preserve known zero-byte request and response sizes across capture, imports, mirrors and full or sanitized exports.
- 📝 **README security** — document static-SVG-only `innerHTML` use and the audited background worker allowed by the manifest validator.
- 📝 **Store dossiers** — record the published v1.14.0 release, re-downloaded and byte-compared against builds from two timezones.
- 🐛 **Auto-scroll after Clear** — when already on, bottom-following survives Clear, Undo and mirror resync until a deliberate upward scroll.
- 🐛 **Overnight Time filters** — exclude missing or invalid request times from active ranges, including zero-duration Server done rows.

## v1.14.0 - 2026-09-14

- 📝 **Store dossiers** — record the published v1.13.0 release, re-downloaded and byte-compared against builds from two timezones.
- 🔧 **Value wrapping** — header, query, cookie and raw values wrap at natural boundaries instead of splitting words and tokens mid-way.
  - Why: `.tab-pane{word-break:break-all}` applied to every value, so "The access t|oken" and UUIDs broke where a space or delimiter sat one character away.
- 🔧 **Details pane typography** — three text sizes, muted key labels, an 18px row rhythm with hairlines, a quiet REQUEST/RESPONSE band and fixed-weight tabs.
- 🔧 **Details pane width** — the side-by-side split defaults to `clamp(440px, 42%, 760px)` and remembers a dragged width across sessions.
- 🔧 **Narrow layout** — the workbench stacks at 800px and the status bar compacts from 900px; stacked mode gives the details pane 60% of the height.
- 🔧 **Key column** — header names size to their content (110–220px) and stack above their values when the details pane is narrower than 520px.
- 🔧 **Grid defaults** — the Match gutter comes first, Server done is hidden, and narrower columns keep Path on the first screen at 1280px.
- ✨ **Elastic Path column** — when the grid is wider than its columns, Path absorbs the surplus so the header band and zebra reach the edge.
- 🔧 **Grid emphasis** — GET renders as quiet text, 3xx/4xx/5xx statuses are bold, zebra stripes and row rules are visible, rows are 25px.
- ✨ **Cell tooltips** — hovering any truncated grid cell shows its full value; the Shift+F10 hint moved from the row tooltip to aria only.
- 🔧 **Column labels** — "ClientStart" and "ServerDone" read "Client start" and "Server done".
- 🐛 **Light theme contrast** — GET and 2xx text darkened so selected and striped rows keep 4.5:1, pinned by contract.
- ✨ **Request identity** — the details header reads as a method badge, the host, a fitted path and a query count, with a tooltip and a Copy URL control.
  - Why: a 1,215-character request line was one ellipsised run, so the part that identifies the request was the part that got cut.
- 🐛 **Header truncation** — whatever the header drops now carries a visible ellipsis, so it can never paint a shorter URL than the request used.
- ✨ **Response summary** — a strip under the title keeps status, type, size, duration, protocol and a notable header visible on every tab.
- ✨ **URL breakdown** — the URL row shows the address in parts with a control that opens the Query tab, and long values clamp behind a Show all toggle.
- 🐛 **URL selection** — selecting the URL row yields the whole address, including credentials, query and fragment, and none of the controls beside it.
- ✨ **Tab counts** — Query and Cookies carry their count, an empty pane is marked, and a tab that has nothing for the new request falls back to Headers.
- 🔧 **Pane toolbar** — search and the copy actions share one sticky toolbar at the top of the pane instead of a band above and a bar below.
- 🔧 **JSON tree** — sibling keys line up, long strings fold, deep nodes start collapsed, and Expand all reaches a hit inside a collapsed node.
- 🔧 **Raw tab** — the request line separates method, path and protocol, a rule marks where the body starts, and a JSON body is highlighted.
- ✨ **Collapsible inspectors** — clicking REQUEST or RESPONSE collapses that half; the split and the collapsed state survive a reload.
- 🔧 **Row states** — primary selection, multi-selection, search hits and the current hit are told apart instead of sharing one look.
- 🔧 **Columns menu** — checkboxes group under Identity, Timing and Payload, with Select all, Deselect all and Reset in a header row.
- ✨ **Empty state** — before a selection the pane explains how to open a request instead of showing two empty tab strips.
- 🔧 **Row menu order** — Filter, then Select and Compare, then the copy formats behind disclosures, instead of six copy formats first.
- ✨ **Japanese UI** — the row menu, pane toolbars, Columns menu, inspector labels and screen-reader names all speak Japanese.
- 🐛 **Empty-tab contrast** — the empty-tab signal is a muted label and a marker at full opacity, so it keeps 4.5:1 in both themes.
- 🐛 **Observer leak** — the pane search keeps one resize observer per pane instead of leaving one behind on every row selection.
- ✨ **Segmented URL** — the URL row reads as host, path and decoded `name=value` tokens, so a 31-parameter address is legible instead of one encoded run.
  - Why: the rendering falls back to the raw token whenever the parts would not rebuild the address byte for byte, so it can never show a URL the request did not make.
- ✨ **Nested query values** — a parameter that carries its own `k=v&k=v` string expands one level behind a toggle, and comma lists break after the comma.
- ✨ **Pane search everywhere** — Query, Request Headers, Request Cookies and Response Headers get the same search field Body and Raw have.
- ✨ **JWT structure** — the three segments are tinted, the row carries an expiry chip, and the decoded claims file directly under the header that holds the token.
- ✨ **Cookie header summary** — a request Cookie header reads as a count that opens the Cookies tab, with the raw string behind Show all.
- ✨ **Row copy** — hovering a header, cookie or query row reveals a Copy control for that one value.
  - Why: it routes through the same sanitizer as the pane’s Copy sanitized, so a row copy is never the looser of the two; the grid states what its rows are rather than guessing from the label.
- ✨ **Short pane column** — docked at the bottom, the two inspectors become one scrolling column with sticky Request and Response captions instead of two peepholes.
  - Why: at 1440x420 each half showed four rows, so a 503’s response headers were unreachable without resizing the whole window.
- ✨ **Columns that fit** — when the grid is narrower than its columns, the least important ones step aside and the Columns menu says how many.
  - Why: auto-hiding is never written to your saved columns, and "Show anyway" pins one back; Reset and hiding a column clear the pin.
- 🔧 **Sort stays explicable** — the column the grid is sorted by is never auto-hidden, so the order always has its arrow on screen.
- 🐛 **Sort arrow** — the arrow no longer falls outside its header cell, at any column width or font.
- 🐛 **Keyboard focus** — focus is never dropped to the page when a column, the divider, or a pane control disappears under it.
- 🐛 **Resize gestures** — a keyboard resize keeps its column while you hold it, and a drag released outside the window no longer freezes the fit.
- ✨ **Timing table** — one row per phase with a swatch, a waterfall bar, the duration and its share of the total; the legend and the duplicate list are gone.
  - Why: the pane showed every number three times and never said that 99.6% of a 2.45 s request was spent waiting.
- 🔧 **Response tabs** — Headers · Body · Timing · Cookies · Raw. Preview is folded into Body, which picks its renderer: JSON tree or text, rendered HTML or source, image stage, hex dump.
  - Why: for JSON, Preview was Body without the tree, the copy actions or the search, and it kept Timing two tabs away.
- ✨ **Cookie tables** — both Cookies panes are tables with Name, Value, Domain, Path, Expires and Flags; Max-Age is shown as the absolute expiry it computes to.
- 🐛 **Sub-millisecond timings** — a 0.4 ms phase reads "< 1 ms" instead of "0 ms", and time the phases do not account for is shown as its own row.
- 🐛 **HTML preview in dark theme** — the rendered HTML frame paints on its own white ground, so a page’s default black text no longer sits on the dark pane.
- 🐛 **Cookie value column** — Value stays the widest column and the Show all control keeps its words at every pane width, instead of collapsing to one character per line.
- ✨ **Japanese timing** — the seven phase names, the HTML frame’s accessible name and the share column’s markers follow the panel language.
- ✨ **Japanese status bar** — every message the panel writes to the status bar, and every toast a copy leaves, now follows the panel language.
  - Why: a copy that failed answered in Japanese while the same copy succeeding answered in English.
- ✨ **Japanese comparison view** — its headings, close control and accessible name translate, and a language switch made while it is open repaints it.
- ✨ **Japanese search colours** — the search panel names a colour the way the row menu already did, through one lookup.
- 🔧 **Separator announcements** — the grid separator announces its name and its percentage in the reader’s language, like the inspector divider beside it.
- 🔒 **Operation name** — the GraphQL operation label reads the same in every sanitized copy and inside a copied body, instead of being redacted in one and printed in the others.
- 🐛 **URL search hits** — a keyword found inside the clamped URL row is revealed instead of being counted and then hidden.
- 🔧 **JWT segments** — the three parts are told apart by more than hue, so the structure reads without relying on colour.
- 🐛 **Timing share column** — the share keeps its gap from the duration, so the Total row no longer reads "2.45 s100.0%".
  - Why: the shared table-cell rule outranked the column's own padding, so the gap was never applied.
- 📝 **Store screenshots** — the four 1280 x 800 screenshots show the current panel, and `npm run store:screenshots` regenerates them.

## v1.13.0 - 2026-08-29

- 🐛 **Stream queue overflow** — the page-side queue keeps connection lifecycle events, drops data frames first, and the panel reports how many were lost.
  - Why: silent oldest-first trimming could erase a connection's existence or leave it Open forever, with no marker.
- 🐛 **Stream capture failures** — three straight drain failures surface a status message instead of the toggle silently claiming capture is on.
- 🔧 **Mirror hygiene** — body requests time out like commands, one import transfer per tab, no unbounded SSE observer types, and evicted rows leave the socket maps.
- 🐛 **Focus fallbacks** — comparison and resend closes fall back to the grid when the invoking row is gone, and Tab dismisses transient menus.
- 🐛 **Hidden guards** — `.status-details{display:contents}` defeated `hidden` at wide widths; the toolbar steam now keeps a resting value under reduced motion.
- 🔧 **Header names** — the Headers/Cookies key column grows to the longest name instead of painting across the value text.
- 📝 **Language help** — the pre-translation fallback in panel.html matches the dictionary again, pinned by contract.
- 🐛 **Comparison view** — `.inspector-panels{display:flex}` defeated the `hidden` attribute; the third shipped instance of this trap, now pinned by contract.
- 🔧 **Keep/Delete Selected** — both arm the same 10-second Undo the toolbar Clear has, instead of destroying rows silently and irreversibly.
- 🐛 **Badge contrast** — keyword chips used the raw highlight palette as 9px text, failing AA in both light themes; they now use per-theme text-safe variants.
- 🐛 **Search Escape** — closing the panel with Esc returns focus to the search toggle instead of dropping the keyboard user onto the page body.
- 🐛 **Pane search inset** — the sticky-bar fix was declared on a non-scrolling child and never took effect; it now sits on the scrollport.
- ✨ **Grid paging keys** — Home, End, PageUp, and PageDown navigate the request grid, which retains tens of thousands of rows.
- 🐛 **Split resizing** — dragged pane splits rescale with the window instead of freezing at fixed pixels that clipped the response pane or crushed the grid.
- ✨ **Japanese dialog coverage** — the export and full-output dialogs, the sample guide's evidence half, empty-state buttons, and resend errors now translate.
  - Why: several composed strings bypassed the dictionary and overwrote applied translations with hardcoded English.
- 🐛 **Resend failures** — a dead mirror port now reads "the DevTools session is not connected" instead of Chrome's raw port error.
- 🐛 **Mirror resend parity** — the mirror tab's success message now warns when recording is paused, matching the DevTools session's wording.
- 🐛 **Stream transcripts** — live WS/SSE logs no longer enter the 32 MiB body cache, whose eviction could silently wipe an open connection's frames.
  - Why: the cache accounts a body once at admission; a transcript that keeps growing broke the accounting and then lost the data.
- 🐛 **Mirror reattach** — a reattached tab rebuilds its table when a new DevTools session connects, instead of matching rows by bare id.
  - Why: row ids restart at 1 per session, so id-matching aliased the old session's rows onto the new session's requests.
- 🔧 **Mirror robustness** — duplicated tabs no longer settle each other's callbacks, snapshot chunks split by size too, and an oversized body is refused honestly instead of timing out.
- 🐛 **Paused stream closes** — a socket that closes while capture is paused now marks its row Closed with a duration, instead of reading Open forever.
- 🐛 **Clear-undo after navigation** — rows held by the undo snapshot flip to the honest navigation state too, so Undo no longer grinds them through doomed body fetches.
- ⚡ **Grid focus** — focusing a row flips two tab stops instead of sweeping every rendered row, and the mirror tab dedupes incoming rows in O(1).
- ✨ **Changelog format** — entries are one emoji-tagged line again, with an optional `Why:` line under them.
  - Why: entries had drifted to 688 characters on average by v1.12.0; `changelog:check` now caps and tags them.
- 🐛 **Edge listing link** — both READMEs linked the storefront by Partner Center product GUID and returned 404.
  - Why: only Chrome's API item id doubles as its storefront id; Edge's two ids are separate. `version:check` guards both now.
- 🐛 **store:pages deletion** — cleared nothing on either store, so uploads were appended and screenshots duplicated.
  - Why: the slot label alternation was unparenthesized, and the console's delete confirmation was never answered.
- 🐛 **Edge abort message** — no longer blames a certification lock it has not checked.
  - Why: the listing read "In the Store"; the real fault was its own confirmation selector.
- 🐛 **Archive reproducibility** — the release ZIP rebuilds to the same digest in any timezone, not only UTC.
  - Why: fflate writes DOS timestamps from a Date's local fields, so JST wrote 09:00 where CI wrote 00:00.
- 🐛 **store:pages identifiers** — finds this repository's store ids without an `.env`, so a fresh checkout runs.
- 📝 **Store dossiers** — record v1.12.0 as observed, with the asset re-downloaded and byte-compared.

## v1.12.0 - 2026-08-26

- ✨ **store:pages** — swaps the listing images on both store consoles from the operator's machine; nothing is submitted.
  - Why: the Chrome Items API and the Edge Update API take packages only, so images were the last manual release step.
- 🐛 **Path/URL quick filters** — built the rule from the query string too, so it matched one request instead of a class.
  - Why: query strings are per-request state. Menu labels also shorten at 48 characters instead of wrapping the viewport.
- 🔧 **Copy full (unsanitized)** — the eight formats moved from a modal into the row menu; one click, no dialog round trip.
- 🐛 **Export-safety dialog** — showed its three export buttons in every mode, including per-action copy confirmations.
  - Why: `.data-safety-choices{display:grid}` had no `[hidden]` companion, and `display` outranks the UA hidden rule.
- 🐛 **Binary responses** — arrived as mojibake with an empty Preview; they now render as a hexdump with type and size.
  - Why: every cached body went through `TextDecoder`, which substitutes U+FFFD for bytes it cannot interpret.
- 🐛 **Response Preview** — a 1x1 tracking pixel drew one invisible dot; small images are now enlarged on a checkerboard.
- ✨ **Match column** — one chip per matched search keyword, in that keyword's own colour, beside ID.
  - Why: a row matching several keywords could only ever wear the first one's tint. Past three, chips collapse into "+N".
- 🔧 **Row isolate/exclude** — follows the column you right-clicked instead of always filtering by domain.
- 🐛 **Three placement defects** — the details header prefixed the status, Auto-scroll moved nothing, and scrolled-to rows sat under sticky headers.
- 🐛 **Japanese line breaking** — dialog prose broke mid-word; it now breaks by phrase and the document declares its language.
- 🔧 **Support illustration** — the otter's eye read as a dash at 6x and is now two solid squares.
- 🔧 **Support dialog art** — redrawn as pixel art composited from the toolbar mark rather than a freehand otter.
  - Why: every freehand attempt drifted into a bear-cub silhouette; the shipped mark already solves the proportions.
- 🔧 **Support dialog copy** — a four-line paragraph became one line plus three chips; the pinned commitments stay in full.
- 🐛 **data: and blob: URLs** — rendered a blank Domain and a Path naming an origin the browser never contacted.
  - Why: they carry no host and their payload lands in `pathname`. Domain now names the scheme, so they filter like any other.
- 🔧 **Request retention** — unlimited out of the box, so a long session no longer drops the request you were looking for.
  - Why: the 1 MiB per-body and 32 MiB shared-cache limits are unchanged, so the growth is row metadata, not payloads.
- ✨ **Japanese dialog labels** — 52 item names now switch with the language, not just the explanatory prose.
  - Why: toolbar buttons and column headers stay English so a written instruction still names the control you click.
- 📝 **READMEs** — link the published Edge and Chrome listings, replacing the stale "not yet published" claim.
- 🐛 **Undock explainer** — pinned at 440px while its text needed ~800px, wrapping five of seven Japanese lines mid-sentence.
- ✨ **Domain summary** — an optional strip above the grid with each domain's request count, bytes, and 4xx/5xx count.
  - Why: clicking a domain writes the same multiText rules the Filters popup and row menu share, so it clears there too.
- ✨ **Japanese coverage** — every explanatory surface translates now, tooltips included via `data-i18n-title`.
- ✨ **Header column** — bind a hidden column to any header name; response headers win, request headers are the fallback.
- ✨ **WebSocket HAR export** — frames export as Chrome-shaped `_webSocketMessages`, with every fidelity loss declared.
  - Why: sanitized exports omit frames as body-class data and mark the omission; SSE rows never gain the key.
- ✨ **Paste cURL** — the resend dialog prefills from a pasted command, so Chrome's "Copy as cURL" imports as-is.
  - Why: unsupported flags are refused by name rather than guessed at.
- ✨ **Three small additions** — domain quick filters in the row menu, sanitized CSV export, and Ctrl/⌘+Shift+M for the mirror tab.
- ⚡ **Responsiveness pass** — clicking away from a large selection no longer freezes the panel; HAR export uses four workers.
  - Why: the row-replacement path ran a full-table DOM query per selected row, which was quadratic.
- 🔧 **Verification toolchain** — the mirror's real-browser suite moved into the repository, and `vendor/fflate.js` is sha256-pinned.
- 🐛 **Mirror link** — closed five robustness gaps, including reattach after DevTools reopens and command timeouts.
- ✨ **Settings dialog** — one opener gathering Language, Theme, and retention; the undock explainer became visual cards.
- ✨ **"Keep DevTools open" dialog** — the mirror tab now explains the docked case, where there is no window to minimize.
- 📝 **Store dossiers** — record the published v1.11.0 release, re-downloaded and byte-compared against a local build.
- 📝 **Dossier defects** — the Chrome upload step still named the v1.10.0 archive, and an evidence sentence was duplicated.
- ✨ **Pop-out mirror tab** — 🪟 opens the panel as a browser tab that live-mirrors the DevTools session; no new permissions.
- 🐛 **Hidden toolbar buttons** — `.topbar button` silently overrode the `hidden` attribute, so scripted hiding did nothing.
- 🔧 **Navigation** — capture explicitly survives it, and discarded bodies say "navigated away" instead of timing out later.
- 📝 **READMEs** — document opening the panel in its own browser tab.
- ✨ **Sanitized Markdown copy** — an issue-ready block per row, or one compact table for a multi-row selection.
- ✨ **HAR WebSocket import** — imported conversations thread into the same Body panes as live capture, sorted by time.
- 📝 **Store descriptions** — rewritten around safe-by-default sharing, charset decoding, diffing, and the mirror tab.
- 📝 **Store media** — the four screenshots and the README tour GIF re-captured against the current panel.
- ✨ **Edit and resend** — re-send a captured request unchanged, or edit method, URL, headers, and body first.
  - Why: the inspected page issues it over the DevTools eval API, so cookies, CORS, and page policies apply as usual.
- ✨ **JWT decoding** — header and claims expand inline with humanized `exp`/`nbf`/`iat`; the signature is not verified.
  - Why: display only — sanitized copies still redact the raw token, and decoded claims never join copies or exports.
- 🐛 **Pop-out auto-minimize** — did nothing for an undocked DevTools window, and now states its outcome either way.
  - Why: `getLastFocused` ignores the `windowTypes` filter (deprecated since Chrome 46) and the new tab had stolen focus.
- ✨ **Mirror remote control** — pause, clear, retention, import, stream toggle, and resend execute in the DevTools session.
- ✨ **Auto-minimize** — opening the mirror tab minimizes an undocked DevTools window; the package's first service worker.
  - Why: single-job and audited, through the permissionless `chrome.windows` API; permissions remain `storage` only.
- 🐛 **Mirror error pile-up** — the viewer ran the automatic body prefetcher, queuing a pull for every streamed row.
- 📝 **Pop-out guidance** — the disconnect status and both READMEs explain the undock-and-minimize setup.
- ✨ **SSE capture** — the opt-in toggle, renamed "Stream capture", records Server-Sent Events beside WebSocket frames.
  - Why: also fixed frames arriving in the same drain batch as their connection being dropped for good.
- 📝 **Manual test checklist** — three sections for this cycle's features, which automation here cannot reach.
- ✨ **Operation column** — reads GraphQL `operationName` and JSON-RPC `method` out of POST bodies; off by default.
- ✨ **WebSocket capture** — opt-in and permission-free; frames thread into the Body panes and survive navigation.
- ✨ **Method badges** — known HTTP methods render as tinted pills, every pair pinned at WCAG AA in all four themes.
- ✨ **Selected-rows export** — the dialog offers "Selected requests only" with a live count, for sanitized and full alike.

## v1.11.0 - 2026-08-21

- 📝 **Store media** — the screenshots and README tour GIF re-captured for the working-otter toolbar.
- 📝 **Japanese README** — a full `README.ja.md`, cross-linked, with emoji section markers; both are version-free now.
  - Why: release links point at `releases/latest`, so cutting a release no longer edits either README. `version:check` pins it.
- 🔧 **Toolbar otter** — works by default and relaxes when petted; it blinks, and the ambient snoring "z" is retired.
- 📝 **store-release skill** — the release and resubmission runbook, with a reference mapping every store failure seen to its cause.
- 📝 **Submission trigger** — documented that store-submit never fires on the release event, so it is dispatched by hand.
  - Why: releases are created with the workflow `GITHUB_TOKEN`, whose events GitHub suppresses to prevent recursion.
- 📝 **Store dossiers** — record the published v1.10.0 release, re-downloaded and byte-compared against a local build.

## v1.10.0 - 2026-08-20

- 🔧 **Otter mascot** — the toolbar mark is a hand-placed 22x15 pixel sprite, with a woken investigator frame on hover.
  - Why: at its real 15-pixel height, smooth vector shapes rasterized into mush.
- 🐛 **"for DevTools" sub-label** — hidden below 1367px, far above where it stops fitting, so most panels never showed it.
- 📝 **Store screenshots** — remade as dark numbered compositions, with the display order now part of the file names.
  - Why: the stores show screenshots in upload order, and the old names carried no ordering at all.
- 📝 **Promotional art** — the tile is the original otter illustration again, and a new 1400x560 marquee reuses that otter.
- 📝 **Listing media** — redesigned: a marquee for featured placements, composed screenshots, and a captioned tour GIF.
- ✨ **store:setup** — a guided runner for the one-time credential setup, piping each value in over stdin.
  - Why: no credential reaches a file, the terminal scrollback, or the process table.
- ✨ **Store submission** — publishing a release uploads that archive to both stores and submits it for review.
  - Why: the archive is rebuilt and digest-compared before upload, so a store can only ever receive reviewed bytes.
- 📝 **Store dossiers** — record the published v1.9.0 release, re-downloaded and byte-compared against a local build.
- 📝 **Update path** — both dossiers document updating an already-listed extension, which differs from a first submission.

## v1.9.0 - 2026-08-19

- 📝 **Release media** — screenshots and the tour GIF re-captured for the redrawn panel; brand animation is frozen for captures.
- 📝 **Store dossiers** — repointed at v1.9.0, stating plainly that CI publishes the release rather than claiming it was observed.
- 📝 **Store dossiers** — record the published v1.8.0 release, re-downloaded and digest-verified.
- 🔧 **Brand mark** — the cat dozes on the sub-label, breathing and flicking its tail, and wakes on hover or focus.
- 🐛 **Request counter** — a search left it reading "1967 / 1967"; it now describes what the grid is actually showing.
- 🔧 **Status bar** — dropped the retention limit, which already has its own toolbar button.
- ✨ **Release publishing** — a version bump reaching `main` rebuilds, verifies version/tag/digest, and publishes the release.

## v1.8.0 - 2026-08-18

- 📝 **Release media** — screenshots and the tour GIF re-captured; the brand mark's cup outline strengthened for 1x.
- 🔧 **Presets** — the separate Presets button is retired and one view preset now lives in the Columns menu.
  - Why: it had shipped broken — its popup closed in the same click that opened it.
- 🔧 **Column Filters popup** — sections start expanded, active columns show a chip, and the header keeps a live rule count.
- 🔧 **Status bar** — decluttered: retention and cache on one line, average latency only, with the detail moved to tooltips.
- 🔧 **Toolbar mark** — the brand and support button merged into one living mark perched over the \"for DevTools\" label.
- ✨ **Search match options** — `Aa`, `\b` and `.*` as one segmented control; an invalid regex marks the input and matches nothing.
- ✨ **Search preferences** — scope, match options and Matches only persist; keyword text never does.
- 🔧 **Ctrl/⌘+F** — context-aware: inside a Body or Raw view it focuses that pane's own search bar.
- ✨ **Collapsed matches** — in-pane search counts hits inside collapsed JSON nodes as \"(+N collapsed)\", with Expand all.
- 🐛 **Meta charset** — HTML declaring its charset only in a `<meta>` tag decoded as mojibake; the first 1 KB is scanned now.
- 🔧 **Highlighted rows** — manual ★ rows share the search-hit tint, so they stay legible without outlines.
- 🐛 **Dark-theme legibility** — search hits were too faint; row and mark mixes were raised and selection gained a 2px outline.
- ✨ **Matches only** — a toggle beside \"+ Add keyword\" narrowing the list to matching rows; it drives HAR export too.
- ✨ **In-pane search** — a pinned search bar in the Body and Raw views, with a match counter and ▲▼ navigation.
- 🐛 **Non-UTF-8 bodies** — decoded as mojibake; they now honour the `Content-Type` charset, and SAZ splits at byte level.
- 📝 **Store submission materials** — checksum, privacy wording, promotional tile, reviewer instructions, and consistency checks.

## v1.7.0 - 2026-08-14

- 🔧 **Changelog policy** — CI requires a new Unreleased bullet for user-facing runtime, UI, icon, privacy, asset, or README changes.
- ✨ **Support routes** — GitHub Sponsors and Ko-fi, with an optional animated in-panel support dialog.
- 🔧 **Retention default** — raised from 5,000 to 20,000 requests.
- 📝 **Chrome support** — documented as verified alongside Microsoft Edge.
- 🔧 **Extension icon** — refreshed for legibility at small sizes.
- 🔧 **Independent-review gate** — retired under explicit repository-owner authorization; Node 22/24 CI stays required.
- 📝 **README** — rewritten in English with a hero tour, a screenshot gallery, and a task-oriented structure.
  - Why: long-form internal material moved to `docs/architecture.md`, the manual test checklist, and this changelog.
- 🔒 **Review trust boundary** — a dedicated workflow verifies the exact-head marker without ever checking out or running PR code.
- 🔒 **Gate red-teaming** — two passes closed bypasses that neutralized the gate without changing a single byte of a step body.
- 🔒 **Boundary limits** — documented from measurement: the commit-status namespace is shared, so a PR workflow can post the same context.
- 🔒 **Dependency audit** — the brace-expansion and js-yaml advisories resolved; the audit is clean.
- 🔒 **Reviewer binding** — the gate binds to the configured reviewer UUID and fails closed on missing or malformed configuration.
- 🔒 **Commit-count check** — the gate fails closed when PR metadata disagrees with the collected set; over 250 commits must be split.
- 🔒 **Exact-head marker gate** — added as the final step of required Node 22/24 CI.
- 📝 **package.json metadata** — description, homepage, support route, and seven search terms, with `store:check` rejecting drift.
- ✨ **Sample exit** — "Exit · restore prior recording state" validates all three sample requests and restores the prior state.
- ✨ **Safe support summary** — copies only an allowlisted version, browser major, coarse OS family, and settings; never traffic.
- ✨ **Sample guide** — four investigation prompts first, revealing the failing request and dominant timing only after an explicit reveal.
- ✨ **Timing phase guide** — in the Response Timing tab and the README, stating what browser-observed values cannot prove.
- ✨ **Filter presets** — save, restore and delete up to 20 named column-filter configurations; no captured data is stored.
- ✨ **Shortcut reference** — opened with `?` or the toolbar button, returning focus on Esc or Close.
- 🔧 **Testable filter state** — serialize, deserialize and normalize exported as pure functions, with Jest coverage.
- 🔧 **Contract tests** — static regression tests keep the filter preset and shortcut features from silently disappearing.

## v1.6.0

- 🔧 Responsive and accessibility hardening: vertical stacking at 700 px and below, popups clamped inside the viewport, and WCAG 2.2 AA contrast in every theme.
- 🔧 Strengthened keyboard sorting, column reordering, row/menu/tab navigation, divider resizing, and focus restoration.
- 🔧 Data-integrity hardening: epoch-based time sorting, timing deduplication, protection against late-arriving body races, and consistent selection and statistics under retention pressure.
- ⚡ Switched naturally ordered live capture to per-frame `DocumentFragment` appends, stabilizing batch rendering and search updates.
- ✨ Added request retention limits, per-body and total response-body limits, eviction and omission states, and a retention policy for HAR/SAZ import.
- 🔒 Made HAR, clipboard, cURL, fetch, and PowerShell output sanitized by default, restricting full output to a per-action warning confirmation.
- 🔧 Established CI gates running Jest, ESLint, format, version, text/lock/package integrity, and audit on Node.js 22 and 24.
- 🔒 Removed the unused `downloads` permission and pinned the actually used `storage` permission with an automated regression check.
- 🔧 Added reproducible release ZIP creation containing only the 10 explicitly allowlisted runtime files.

## v1.5.0

- ✨ Merged the global filter and deep search into one integrated multi-keyword search.
- ✨ Gave each keyword its own input, color selection, match count, and ▲▼ navigation.
- ✨ Search targets: URL / Domain / Path / Method / Status / Type plus request and response bodies and headers, with a scope switch.
- ✨ Six per-keyword highlight colors (yellow, red, green, blue, purple, orange) applied to the row background and the text.
- 🐛 Fixed sticky column headers not staying in place.
- 🐛 Fixed the filter operator dropdown showing nothing other than `contains`.
- ⚡ Improved rendering performance under heavy traffic with `requestAnimationFrame` throttling.
- 🔧 Changed the clear-all button icon (🗑️) and design so it is clearly distinct from the stop-capture button.
- 🔧 Moved the record stop/resume button to the far left of the top bar.
- 🔧 Displayed the brand logo (📡 Network+ for DevTools) on a gradient background.
- 🐛 Fixed the caret disappearing while typing in the search input by saving and restoring focus and caret position.
- 🐛 Fixed search results not updating in real time as new requests arrived.

## v1.4.0

- ✨ Stronger per-column filters (Time: time picker; Method: multi-select; Domain/Path: multiple conditions; URL: compound conditions).
- ✨ Fiddler-style tabbed detail inspector with Request and Response sub-tabs.
- ✨ Column resizing.
- ✨ Auto-scroll toggle.
- ✨ Initiator links that open the source file in DevTools.

## v1.3.0

- ✨ HAR export with full HAR 1.2 support.
- ✨ Keyboard navigation with the arrow keys.

## v1.2.0

- ✨ Global filter with debounce.
- ✨ Column sorting (ascending / descending / off).

## v1.1.0

- ✨ Theme switching (System / Dark / Light).
- ✨ Recording control (Pause / Resume).

## v1.0.0

- ✨ Initial release: live capture, custom columns, and column visibility toggles.
