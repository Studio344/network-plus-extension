# Microsoft Edge Add-ons submission dossier (en-US)

Last reviewed: 2027-01-02

## Submission status and evidence boundary

This dossier is a repository-local recommendation for a future Partner Center submission. It is not evidence that an account exists, a submission was made, certification passed, or a Microsoft Edge Add-ons listing is available.

### Observed repository facts

- The `manifest.json` identifies a Manifest V3 DevTools extension named `Network+ for DevTools`, version `1.29.0`, with one required permission (`storage`), optional scripting and per-origin access for user-initiated resend, packaged 16, 48, and 128 pixel icons, and the extension-page CSP `script-src 'self'; object-src 'self'`.
- The checked-in package guard allows only the seventeen audited runtime files and rejects remote resources, inline scripts, unexpected privileged manifest surfaces, and permission drift. The browser action opens a packaged launcher for the local offline workspace or live recording setup. The background service worker minimizes undocked DevTools when the pop-out opens. These operations require no additional permission, read no current-tab URLs or page data, and do not override New Tab.
- Two `TZ=UTC npm run extension:package` builds produced identical bytes. The archive was built from reviewed commit `f637814cab041be17f8edc994b127f8d9dd2eea0` with the version update applied. Public observation of the release is a post-merge step and is not claimed here. Verify the downloaded GitHub asset against this archive after publication. `network-plus-extension-1.29.0.zip` contains 553177 bytes and has SHA-256 `7660f9b564f0555cd65d340c2e880899936cae437f63df9a16c477e67a2872bd`.
- The download URL after GitHub publication is https://github.com/Studio344/network-plus-extension/releases/download/v1.29.0/network-plus-extension-1.29.0.zip.
- The SHA-256 is safe to publish and useful for integrity checking, but it is not a publisher signature. The operator must obtain the ZIP from the trusted release route and compare the complete digest before upload.

### Checked-in discovery intent

- `package.json` is the reviewable source of intent for the repository/package description, homepage, support route, repository URL, and seven-term search vocabulary. `npm run store:check` ties those values to the reviewed manifest and submission dossier and rejects empty or drifting fields.
- Applying the checked-in intent to GitHub repository settings or a Partner Center listing remains an explicit coordinator/operator action after review.

### Unknown external state

- Partner Center account, product identity, ownership verification, availability, markets, and certification state are unknown and are not claimed.
- No verifiable Microsoft Edge Add-ons listing URL was found in repository evidence. Website and support links therefore use existing public GitHub routes rather than an unverified store route.
- The operator must confirm current Partner Center field labels and category vocabulary before submission because the portal can change independently of this repository.

## Developer account prerequisites

- Register for the Microsoft Edge program in Partner Center using a Microsoft account (MSA) as the Primary Owner. The current Microsoft guide states that Microsoft Edge extension registration has no fee.
- Choose the account country or region, `Individual` or `Company` account type, and publisher display name carefully; the current registration guide states that country/region and account type cannot be changed after enrollment.
- Complete contact details, accept the current developer agreement, and wait for account verification. Company verification can require additional evidence and may take longer.

These are external identity, agreement, and account actions. They are intentionally not performed by repository automation.

## Store properties

**Category recommendation:** `Developer Tools`

**Website URL:** https://github.com/Studio344/network-plus-extension

**Support URL:** https://github.com/Studio344/network-plus-extension/issues/new/choose

**Mature content:** `No`

**Availability:** Unknown and not claimed. The Partner Center operator must explicitly choose visibility and markets after reviewing the current distribution plan.

## Store listing (en-US)

**Locale:** `en-US`

**Extension name:** `Network+ for DevTools`

**Short description:** `Network analysis with sanitized HAR, retention limits, integrated search, accessible UI, and keyboard controls.`

### Detailed description

<!-- store-description:start -->
Network+ for DevTools adds a dedicated network-analysis panel to Microsoft Edge DevTools. It is designed for web developers, QA engineers, and support engineers who need to inspect HTTP evidence and share it safely without leaving the DevTools workflow. Sanitized output is the default for every copy and export action, non-UTF-8 responses are decoded with the correct character set, and any two captured requests can be compared side by side.

The request grid captures traffic reported by the Edge DevTools network API and presents method, status, domain, path, type, duration, size, initiator, URL, and optional waterfall information, with color-coded method badges and an optional Operation column that surfaces GraphQL operation names and JSON-RPC methods detected in request bodies. Users can sort and resize columns, choose visible columns, apply per-column filters, save the column-and-filter setup as a view preset, and run a multi-keyword search across URLs, headers, request bodies, and response bodies with match-case, whole-word, and regular-expression options, optionally narrowing the grid to matching rows only. Captured requests are kept across page navigations, so a redirect or reload does not wipe the evidence being examined; rows whose response bodies could not be retrieved in time are labeled rather than silently dropped.

Selecting a request opens request and response inspectors for headers, bodies, query parameters, cookies, raw data, and timing phases, with the Body view rendering images, HTML, and JSON in place. Two selected requests can be compared side by side to isolate what changed between a working call and a failing one. The Body and Raw inspector views include keyword search, hit navigation, and matching excerpts from available text beyond the preview. Request search finds available response text across the entire capture and opens matches outside the current list filters. The search toolbar reports any bodies it could not inspect. The WebSocket Messages tab searches folded messages with sent and received filters. Response bodies are decoded with the charset declared by the Content-Type header, falling back to a scan of the HTML meta charset, so non-UTF-8 payloads read correctly in both live capture and imported HAR or SAZ files. Scope and match options persist between sessions; search keywords themselves are never stored.

The panel is not confined to the DevTools window. A pop-out action opens Network+ in a full browser tab that mirrors the live capture session, keeping rows, details, and the paused state in sync, which helps on small screens or a second monitor; an undocked DevTools window is minimized automatically at that moment, since capture continues inside it, and a docked DevTools stays as it is. The tab is a full remote control, not just a view: pause and resume, clear with undo, retention changes, HAR or SAZ import, stream capture, and re-sending all execute in the DevTools session over the same extension-internal port, and the tab reflects the session state within a second. WebSocket message recording is on by default in a live DevTools session and can be turned off. Server-Sent Events, from EventSource or fetch streams, are recorded by default too. Messages are listed by direction, and capture does not alter traffic. HAR files that include WebSocket messages recorded by Chromium-based DevTools are restored the same way on import, and captured conversations round-trip: full HAR exports write the frames back out in the same Chromium shape, while sanitized exports omit them with an explicit per-entry marker.

A captured request can also be re-sent to the inspected page’s origin, either unchanged or after editing the method, URL, headers, and body. The browser may request access to that site. The request uses an isolated context in the inspected document and can use the site’s session when selected. Redirects are blocked. The response appears as a new capture when recording is active.

Network+ applies local retention the reader controls. Request rows are retained without a count limit by default, and a limit from 100 to 100,000 can be configured in the Settings dialog. The response body cache uses a 1 MiB per-body limit and a 32 MiB shared limit. Imported HAR response bodies can be read directly from the original file on demand. The status bar reports retention and body-cache conditions so omitted or evicted content is not presented as complete evidence. Clear removes the current working set and offers a bounded 10-second Undo action while retained data remains available.

Clipboard copy and HAR export are user-initiated. Sanitized output is the default and redacts or omits sensitive fields according to the documented policy: a request can be copied as a sanitized one-line summary, a Markdown report ready for a bug tracker or chat, or a cURL, fetch, or PowerShell command, and exports can cover the rows currently displayed or only the selected rows. Full output is never the default. Full HAR export and the full body copies in the Request and Response panes require a warning and one-time confirmation for that action; the row menu's full copy formats are reached through a collapsed group labelled `Copy full (unsanitized)`, which names what it hands out at the point of choosing. Network+ does not save a full-output preference. Users should still review any exported or copied data before sharing it.

An empty panel offers three deterministic, local-only sample requests under reserved `.test` domains. The sample sends no network traffic, pauses live capture to avoid mixing evidence, and includes a prompt-first guide for identifying a 503 request, its dominant Wait (TTFB) phase, a Retry-After header, and the limits of browser-observed timing. No account or test credentials are required.

Network+ supports System, Dark, and Light themes, keyboard navigation, visible focus, screen-reader status announcements, responsive panel layouts, and reduced-motion preferences. A Settings dialog gathers language, theme, and capture retention; explanations and every dialog, including the item names in them, are available in Japanese, while toolbar buttons and column headers stay in English so written instructions still match the UI. The browser toolbar menu opens saved HAR and SAZ captures or guides you through starting live capture. Its Japanese and English language setting is shared with the panel.

Captured traffic stays on your device. The extension runs from packaged code without telemetry, analytics, or advertising. Browser-observed HTTP timing helps investigate slow requests and requires other evidence to establish their root cause.

Choose Report a problem in the toolbar menu to open Google Forms. The link includes the selected display language and fills in the available Network+ version, browser and major version, and OS family. Describe what happened in one field and review the optional system details before sending. Captured traffic stays outside the report link.

Every feature is free, with or without a contribution. If Network+ is useful to you, you can support its development through GitHub Sponsors (https://github.com/sponsors/himiyosh) or Gumroad Coffee (https://himiyosh.gumroad.com/coffee). Both links are optional and open in ordinary browser tabs. The destination site handles any payment.
<!-- store-description:end -->

### Search terms

The current Microsoft Learn publication guide allows at most seven terms and 21 total words. This recommendation uses seven terms and 14 words.

<!-- search-terms:start -->
- network debugging
- developer tools
- HTTP inspector
- HAR export
- request filtering
- response timing
- Edge DevTools
<!-- search-terms:end -->

## Privacy declarations

**Single-purpose statement:** Network+ provides a local Microsoft Edge DevTools workbench for capturing, filtering, searching, comparing, inspecting, user-initiated exporting, and user-initiated re-sending of HTTP request and response evidence from the inspected page.

**Permission justification (`storage`):** Stores the user-selected System, Dark, or Light theme, the language for explanatory text (System, English, or Japanese), and boolean search preferences (scope checkboxes, case / whole-word / regular-expression options, and the Matches only state) in `chrome.storage.local` so these settings persist between DevTools sessions. This permission is not used to store search keyword text, captured URLs, headers, request bodies, response bodies, cookies, or request records.

**Optional permission justification (`scripting` and site access):** Resend requests access to the specific HTTP or HTTPS site only when the user asks to send a request. An isolated script in the inspected document preserves the selected browser session without exposing the request to page scripts. Destinations must be the current origin and redirects are blocked.

**Remote code answer:** `No, I am not using remote code.`

All executable JavaScript and CSS are included in the uploaded package. The Manifest V3 CSP allows scripts only from the extension package and objects only from the extension package.

### Data access, processing, and use

| Question | Recommended disclosure |
|---|---|
| Does the extension handle potentially personal information? | `Yes`. Network traffic can contain personal or sensitive information, and Network+ accesses and processes that traffic locally to provide its user-facing DevTools features. Do not answer `No` merely because processing stays on the device. |
| Data categories | Disclose the current Partner Center categories that cover web browsing activity, website content, URLs, headers, cookies, request bodies, response bodies, and related DevTools metadata. Portal category names must be confirmed at submission time. |
| Purpose | Display, filter, search, compare, retain within documented limits, and export or copy network evidence only as directed by the user. |
| Collection by the developer | Captured traffic is not sent to or stored in developer-controlled systems. The developer can read bug reports users submit through Google Forms. |
| Transmission to third parties | Captured traffic stays on the device. The toolbar's optional bug report link opens Google Forms with only the selected display language, Network+ version, browser name and major version, and OS family when available. |
| Outbound links | The optional support entry — the Network+ brand button in the toolbar (the mark with the pixel otter and coffee cup) — opens a Support dialog listing https://github.com/sponsors/himiyosh and https://himiyosh.gumroad.com/coffee. The dialog issues no network request, embeds no payment form, checkout, or third-party script, gates no functionality, and stores no state. In a copy installed from a store, the toolbar menu's `Write a review` link opens that store's page for Network+, with no data and nothing offered in return. Each link opens a normal browser tab where that site's own practices apply and where any payment is completed; no payment or account data is entered into or handled by the extension. |
| Sale, lending, advertising, or unrelated use | None. |
| Human access by the developer | Maintainers can read reports that users choose to submit through Google Forms or post as public GitHub issues. Captured traffic stays local. |
| Persistent local data | UI preferences only: theme, explanatory-text language, retention setting, column order/visibility/widths, and one saved view preset (column visibility + filter rules). Filter-rule values can include text entered by the user, but Network+ does not persist captured traffic records, headers, or bodies as presets. |
| User-created output | Clipboard payloads and HAR files are created only after a user action. Sanitized output is the default; full output is never the default, is always labelled as unsanitized, requires one-time confirmation for HAR export and for full body copies, and can contain sensitive information. |

**Privacy policy URL:** https://github.com/Studio344/network-plus-extension/blob/main/docs/privacy.md

The policy URL must be checked from a signed-out browser after this document is merged and before it is entered in Partner Center.

## Updating an already-listed extension

The sections above describe a first submission. When a Partner Center product already exists for this extension, the work is a package update against that product: the account prerequisites are already satisfied and no new product is created.

- The `manifest.json` version must be strictly higher than the version the store currently carries. v1.29.0 is higher than v1.28.0; the operator must still confirm the current store version before upload, and the release workflow refuses to publish a version that already has a GitHub release, so a version cannot be silently reused.
- After publication, upload `network-plus-extension-1.29.0.zip` obtained from the trusted release route into the existing product's package section, and compare the complete 64-character SHA-256 recorded above against the downloaded file before submitting.
- Re-check the listing text, screenshots, and privacy answers against this dossier. The listing is not versioned in the portal, so a stale screenshot or description stays live until it is replaced; the four 1280 x 800 screenshots in `docs/store-assets/` show the current inspector, timeline, WebSocket messages, and sanitized export using synthetic traffic. Compare the live detailed description with this dossier every release, since portal text remains unchanged until separately edited. The image swap itself is scripted: `npm run store:pages -- edge` clears the slots it is replacing and uploads the current contents of `docs/store-assets/` as a draft, submitting nothing. It runs on the operator's machine, not in CI. The slot-by-slot procedure below remains the fallback when a console changes shape under it.
- Certification notes for an update should say what changed. The `## v1.29.0` section of `docs/CHANGELOG.md` is the reviewed source for that text.
- An update is a fresh certification pass. Availability, markets, and visibility carry over from the existing product unless the operator changes them, and the previously certified package stays live until the new one passes.
- Field labels and the navigation path for package updates must be confirmed in the live portal, which can change independently of this repository.

## Automated submission

`npm run store:submit -- --store edge` uploads the packaged archive to the existing Partner Center product and publishes the draft submission through the Update API v1.1. The `Submit to Stores` workflow does not run on a GitHub release event. `Publish Release` calls it for both stores right after it creates a new release, as a draft only when `docs/store-assets/` changed since the previous release. To retry or finish a draft, dispatch it manually on the verified release tag for this store.

Before uploading anything, the script rebuilds the archive and compares its SHA-256 against the digest recorded in this dossier. A mismatch aborts the run, so the store can only receive bytes that passed review here.

### Credentials

The workflow reads three repository secrets and never writes their values to the log. Partner Center shows both values when an API key is created; the API key is displayed once.

| Secret | Where it comes from |
|---|---|
| `EDGE_PRODUCT_ID` | The product ID of the existing Partner Center product |
| `EDGE_CLIENT_ID` | The client ID shown with the Partner Center API key |
| `EDGE_API_KEY` | The API key created in Partner Center |

The secrets belong to the `store-submission` GitHub Actions environment. Adding a required reviewer to that environment makes every submission wait for a human approval; leaving it without rules lets the workflow submit unattended.

### Failure modes the operator must expect

- A version that is not strictly higher than the published one is rejected at upload. The release workflow already refuses to republish a version, so this can only happen if the store carries a newer version than the repository.
- Certification runs after the submission is accepted. A `Succeeded` publish operation means the submission was accepted for certification, not that it is live.
- The API key is displayed once at creation and expires; when it does, the upload fails with an authorization error and the key must be replaced in the repository secret.

## Certification testing notes

For this release, use the reviewed ZIP to open large HARs in DevTools and the pop-out. Confirm the expected request count, row order, and final response content. While a live response is held, check that the pending request appears and updates in place on completion. From the browser’s New Tab, choose `Open HAR or SAZ` from the Network+ toolbar menu to open the separate workspace for saved captures.

No account, credentials, subscription, remote service, or live customer traffic is required.

1. Use the exact ZIP uploaded for certification. For repository-side reproduction, run `npm run extension:package`, extract `dist/network-plus-extension-1.29.0.zip` into a new folder, open `edge://extensions/`, enable Developer mode, choose `Load unpacked`, and select the extracted folder. A ZIP file itself is not selected by `Load unpacked`.
2. Open a local blank page such as `data:text/html,<title>Network%2B%20certification</title>`, open Microsoft Edge DevTools, and select the `Network+` panel.
3. With no captured requests, select `Explore sample capture`. Verify that exactly three synthetic requests appear: a 200 GET to `api.network-plus.test`, a 503 POST to `checkout.network-plus.test`, and a 304 GET to `static.network-plus.test`. The status must state `No network traffic was sent.` and that live recording is paused.
4. Select the 503 `POST /v1/orders/preview` request. Open the Response `Timing` tab and verify a total duration of 2,450 ms, with `Wait (TTFB)` at 2,200 ms as the dominant phase. Open `What do the timing phases mean?` and verify that the guidance says browser timing does not prove packet loss, cabling or RF faults, or a definitive server root cause.
5. Select `Sample guide`. Before selecting `Reveal evidence`, verify that only four investigation questions are shown. Select `Reveal evidence` and verify the failed request, HTTP 503, 2,450 ms total, `Wait (TTFB) · 2,200 ms`, `Retry-After: 30 seconds`, and the browser-evidence limitation.
6. Select the export action, then select `Export sanitized HAR`. Verify that `network-plus-sanitized.har` is downloaded only after the user action and that the HAR records the sanitization policy. Do not select full output for routine certification evidence.
7. Select `Clear`. Verify that the sample rows and details disappear, recording returns to its prior state, and `Undo clear` is offered for 10 seconds. Select `Undo clear` once to restore the bounded snapshot, then select `Clear` again to exit sample mode.
8. Select the Network+ brand button in the toolbar (the mark with the pixel otter and coffee cup). Verify that the Support dialog opens, lists the GitHub Sponsors and Gumroad Coffee links, states that Network+ sends them no data, contains no payment form, and issues no network request when opened. Verify that each option exposes one action that opens its page in a browser tab, that no clipboard write occurs, and that `Esc` or `Close` returns focus to the brand button.
9. Open the browser toolbar menu and switch between English and Japanese. Choose `Report a problem` and verify that Google Forms opens with the available extension, browser, and OS details and one required description field. This optional check requires access to Google Forms. Leave the form unsubmitted. A copy installed from a store also shows `Write a review`, which opens this listing; an unpacked copy does not.

## Asset inventory

Each 1280 x 800 screenshot has a headline above an unscaled panel view. The current panel imports the deterministic fixture from `createStoreCapture()` in `scripts/render-store-screenshots.js`. All traffic uses the reserved `api.network-plus.test` example domain. The capture contains synthetic data. Run `npm run store:screenshots` with `CHROME_BIN` to regenerate the screenshots and listing artwork on the operator's machine.

| File | Depicted state | Synthetic evidence |
|---|---|---|
| `docs/store-assets/logo-300.png` | 300 x 300 Network+ logo derived from the checked-in extension mark | No traffic data |
| `docs/store-assets/chrome-small-promo-440x280.png` | 440 x 280 text-free brand tile: the bundled otter illustration beside the current extension icon | No traffic data; fills the Edge Small promotional tile slot and the Chrome required small-promo slot |
| `docs/store-assets/chrome-marquee-1400x560.png` | 1400 x 560 brand marquee: the same scene with the wordmark and feature tagline | No traffic data; fills the Edge Large promotional tile slot (1400 x 560 per the Partner Center listing guide) and the Chrome marquee slot |
| `docs/store-assets/screenshot-1-request-detail-1280x800.png` | Request grid with the synthetic 503 row selected and response headers visible | `api.network-plus.test/v1/checkout`, `Retry-After: 5`, offline import status |
| `docs/store-assets/screenshot-2-timeline-1280x800.png` | Request timeline and relative time selection | Synthetic requests, status and latency distribution |
| `docs/store-assets/screenshot-3-websocket-1280x800.png` | WebSocket messages with search and formatted JSON | Synthetic sent and received order messages |
| `docs/store-assets/screenshot-4-sanitized-export-1280x800.png` | User-initiated export dialog with the sanitized HAR action as the safe default | No real captured values; full-output boundary is stated |

Machine-readable provenance and expected dimensions are recorded in `docs/store-assets/inventory.json` and enforced by `npm run store:check`.

## Source record

| Source | Observed document metadata | Accessed | Use in this dossier |
|---|---|---|---|
| [Register as a Microsoft Edge extension developer](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/create-dev-account) | Current Microsoft Edge program registration guide | 2026-08-14 | No-fee registration, account type, publisher identity, agreement, and verification prerequisites |
| [Publish a Microsoft Edge extension](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension) | Current Microsoft Edge publication guide | 2026-08-14 | Required listing fields, 250-10,000 character description, 300 x 300 recommended logo, optional 440 x 280 small tile, allowed screenshot dimensions, privacy declarations, search-term limits, and certification notes |
| [Developer policies for the Microsoft Edge Add-ons store](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies) | Microsoft Edge Add-ons developer policies | 2026-08-14 | Accurate representation, single purpose, testability, permission minimization, screenshot clarity, and personal-information disclosure |
| [Public repository](https://github.com/Studio344/network-plus-extension) | Public GitHub repository | 2026-08-14 | Website route and repository evidence |
| [Public support route](https://github.com/Studio344/network-plus-extension/issues/new/choose) | Existing GitHub Issues chooser route | 2026-08-14 | Support contact route |
| [Public v1.7.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.7.0) | Release published 2026-08-14 with one 140249-byte ZIP asset; SHA-256 re-verified from a fresh download | 2026-08-14 | Last publicly observed release; superseded as the upload source by v1.8.0 |
| [Public v1.8.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.8.0) | Released 2026-08-18 by the tag-triggered publishing workflow with one 150672-byte ZIP asset; SHA-256 re-verified from a fresh download | 2026-08-18 | Superseded as the upload source by v1.9.0 |
| [Public v1.9.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.9.0) | Released 2026-08-19 by the main-push publishing workflow with one 151681-byte ZIP asset; SHA-256 re-verified from a fresh download and byte-compared against the local build | 2026-08-19 | Superseded as the upload source by v1.10.0 |
| [Public v1.10.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.10.0) | Released 2026-08-20 by the main-push publishing workflow with one 152096-byte ZIP asset; SHA-256 re-verified from a fresh download and byte-compared against the local build | 2026-08-21 | Superseded as the upload source by v1.11.0 |
| [Public v1.11.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.11.0) | Released 2026-08-21 by the main-push publishing workflow with one 152202-byte ZIP asset; SHA-256 re-verified from a fresh download and byte-compared against the local build | 2026-08-21 | Superseded as the upload source by v1.12.0 |
| [Public v1.12.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.12.0) | Released 2026-08-26 by the main-push publishing workflow with one 206937-byte ZIP asset; SHA-256 re-verified from a fresh download and byte-compared against a `TZ=UTC` local build | 2026-08-27 | Superseded as the upload source by v1.13.0 |
| [Public v1.13.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.13.0) | Released 2026-08-28 by the main-push publishing workflow with one 214781-byte ZIP asset; SHA-256 re-verified from a fresh download and byte-compared against local builds from two timezones | 2026-08-29 | Superseded as the upload source by v1.14.0 |
| [Public v1.14.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.14.0) | Released 2026-09-13 by the main-push publishing workflow with one 298596-byte ZIP asset; SHA-256 re-verified from a fresh download and byte-compared against local builds from two timezones | 2026-09-14 | Superseded as the upload source by v1.15.0 |
| [Public v1.15.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.15.0) | Released 2026-10-07 with one 299699-byte ZIP asset; SHA-256 re-verified from a fresh download on 2026-10-12 | 2026-10-12 | Superseded as the upload source by v1.16.0 |
| [Public v1.16.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.16.0) | Released 2026-10-12 by the main-push publishing workflow with one 301505-byte ZIP asset; SHA-256 re-verified from a fresh download and byte-compared against a fresh `TZ=UTC` build | 2026-10-12 | Superseded as the upload source by v1.17.0 |
| [Public v1.17.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.17.0) | Released 2026-11-15 with one 317717-byte ZIP asset. The re-downloaded asset matched the reviewed UTC build byte for byte. | 2026-11-15 | Superseded as the upload source by v1.18.0 |
| [Public v1.18.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.18.0) | Published 2026-11-17 with one 378288-byte ZIP asset. | 2026-11-17 | Superseded as the upload source by v1.19.0 |
| [Public v1.19.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.19.0) | Published 2026-11-18 with one 422053-byte ZIP asset. The downloaded ZIP matched the reviewed artifact byte for byte. | 2026-11-18 | Superseded as the upload source by v1.19.1 |
| [Public v1.19.1 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.19.1) | Published 2026-11-18 with one 424236-byte ZIP asset. The downloaded ZIP matched the reviewed artifact byte for byte. | 2026-11-18 | Superseded as the upload source by v1.20.0 |
| [Public v1.20.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.20.0) | Published 2026-11-18 with one 429567-byte ZIP asset. GitHub reports the asset SHA-256 as the digest pinned for v1.20.0. | 2026-12-08 | Superseded as the upload source by v1.21.0 |
| [v1.21.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.21.0) | Tagged 2026-12-08 in the repository. This dossier pinned one 464714-byte ZIP with SHA-256 `7cf7364537d517076a775fbf8f15d6d3e90572acfe296010ee59b041b62a6331`. The public asset was not re-read at the v1.22.0 cut. | 2026-12-25 | Superseded as the upload source by v1.22.0 |
| [v1.22.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.22.0) | Tagged 2026-12-25 in the repository. This dossier pinned one 524351-byte ZIP with SHA-256 `7ccaddcccc886c2aab175dcc6ac4ce13b430db5aa23fde1b53930548318422f8`. The public asset was not re-read at the v1.23.0 cut. | 2026-12-28 | Superseded as the upload source by v1.23.0 |
| [v1.23.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.23.0) | Tagged 2026-12-28 in the repository. This dossier pinned one 527606-byte ZIP with SHA-256 `34f23f4ae745ec20b6daf496d078f8ee7d5449677559d109dcdb9b317de50580`. The public asset was not re-read at the v1.24.0 cut. | 2026-12-29 | Superseded as the upload source by v1.24.0 |
| [v1.24.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.24.0) | Tagged 2026-12-29 in the repository. This dossier pinned one 530533-byte ZIP with SHA-256 `4199bd27b203f9c8212280df8ebf300fa14af6386733ffdc5b8669a4ddbaec5d`. The public asset was not re-read at the v1.25.0 cut. | 2026-12-30 | Superseded as the upload source by v1.25.0 |
| [v1.25.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.25.0) | Tagged 2026-12-30 in the repository. This dossier pinned one 532258-byte ZIP with SHA-256 `400c63f16f1d2891894c761e9f88390db020a6354caf2daaf4e94c60bd1b4420`. The public asset was not re-read at the v1.26.0 cut. | 2026-12-31 | Superseded as the upload source by v1.26.0 |
| [v1.26.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.26.0) | Tagged 2026-12-31 in the repository. This dossier pinned one 541334-byte ZIP with SHA-256 `9045cb65d96577a894bc4818ca646c212e81e250c3780d6e7f693be78aa45eb3`. The public asset was not re-read at the v1.27.0 cut. | 2027-01-01 | Superseded as the upload source by v1.27.0 |
| [v1.27.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.27.0) | Tagged 2027-01-01 in the repository. This dossier pinned one 547848-byte ZIP with SHA-256 `358fc9925a70595e85c16407021706a547dd6ed75ea141a56594b8c21548ccf3`. The public asset was not re-read at the v1.28.0 cut. | 2027-01-01 | Superseded as the upload source by v1.28.0 |
| [v1.28.0 release](https://github.com/Studio344/network-plus-extension/releases/tag/v1.28.0) | Tagged 2027-01-01 in the repository. This dossier pinned one 548713-byte ZIP with SHA-256 `43352aca476e0ac5134aaaaa4c4969bd1ec875f31a91f079e362641795c51691`. The public asset was not re-read at the v1.29.0 cut. | 2027-01-02 | Superseded as the upload source by v1.29.0 |
