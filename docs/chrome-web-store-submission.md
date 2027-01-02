# Chrome Web Store submission dossier (en-US)

Last reviewed: 2027-01-02

## Submission status and evidence boundary

This dossier is a repository-local recommendation for a future Chrome Web Store submission. It is not evidence that a Chrome Web Store developer account exists, a registration fee was paid, a submission was made, review passed, or a public listing is available.

### Upload artifact

- **Release candidate** — `v1.29.0` (cut 2027-01-02)
- **ZIP** — `network-plus-extension-1.29.0.zip`
- **Size** — `553177 bytes`
- **SHA-256** — `7660f9b564f0555cd65d340c2e880899936cae437f63df9a16c477e67a2872bd`
- **Download after publication** — https://github.com/Studio344/network-plus-extension/releases/download/v1.29.0/network-plus-extension-1.29.0.zip

Two `TZ=UTC npm run extension:package` builds produced identical bytes. The archive was built from reviewed commit `f637814cab041be17f8edc994b127f8d9dd2eea0` with the version update applied. Public observation of the release is a post-merge step and is not claimed here. Verify the downloaded GitHub asset against this archive after publication. The digest is safe to publish and is useful for integrity checking, but it is not a publisher signature. Only upload after obtaining the ZIP from the trusted release route and comparing the complete digest.

### Observed repository facts

- The `manifest.json` identifies a Manifest V3 DevTools extension named `Network+ for DevTools`, version `1.29.0`, with one required permission (`storage`), optional scripting and per-origin access for user-initiated resend, packaged 16, 48, and 128 pixel PNG icons, and the extension-page CSP `script-src 'self'; object-src 'self'`.
- The package guard allows only the seventeen audited runtime files and rejects remote resources, inline scripts, unexpected privileged manifest surfaces, and permission drift. The browser action opens a packaged launcher for the local offline workspace or live recording setup. The background service worker minimizes undocked DevTools when the pop-out opens. These operations require no additional permission, read no current-tab URLs or page data, and do not override New Tab.
- The same runtime uses Chromium extension APIs without an Edge-only code path. Historical pre-v1.16.0 verification used Chrome 151: it loaded the manifest without extension errors, all 98 real-browser regression scenarios passed, and the Network+ DevTools panel was confirmed manually. This is not a new manual verification of the candidate release.

## Developer account prerequisites

- Register the long-term owner email in the Chrome Web Store Developer Dashboard. The email cannot be changed after account creation; transferring an item requires a separate process.
- Accept the current Chrome Web Store developer agreement and policies.
- Pay the one-time developer registration fee shown by the live dashboard. Google's public registration guide confirms that a fee is required but does not state a universal amount, so the operator must verify the amount and currency before payment.
- Complete the developer-account contact and publisher information and verify the developer email before submitting an item.

These are external account, payment, identity, and agreement actions. They are intentionally not performed by repository automation.

## Store listing (en-US)

**Primary language:** `English (United States)`

**Extension name:** `Network+ for DevTools`

**Summary:** `Network analysis with sanitized HAR, retention limits, integrated search, accessible UI, and keyboard controls.`

**Category recommendation:** `Developer Tools`

**Homepage URL:** https://github.com/Studio344/network-plus-extension

**Support URL:** https://github.com/Studio344/network-plus-extension/issues/new/choose

### Detailed description

<!-- chrome-store-description:start -->
Network+ for DevTools adds a dedicated network-analysis panel to Google Chrome DevTools. It is designed for web developers, QA engineers, and support engineers who need to inspect HTTP evidence and share it safely without leaving the DevTools workflow. Sanitized output is the default for every copy and export action, non-UTF-8 responses are decoded with the correct character set, and any two captured requests can be compared side by side.

The request grid captures traffic reported by the Chrome DevTools network API and presents method, status, domain, path, type, duration, size, initiator, URL, and optional waterfall information, with color-coded method badges and an optional Operation column that surfaces GraphQL operation names and JSON-RPC methods detected in request bodies. Users can sort and resize columns, choose visible columns, apply per-column filters, save the column-and-filter setup as a view preset, and run a multi-keyword search across URLs, headers, request bodies, and response bodies with match-case, whole-word, and regular-expression options, optionally narrowing the grid to matching rows only. Captured requests are kept across page navigations, so a redirect or reload does not wipe the evidence being examined; rows whose response bodies could not be retrieved in time are labeled rather than silently dropped.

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
<!-- chrome-store-description:end -->

Do not add unrelated search phrases to the description. Chrome Web Store metadata must describe the extension naturally and comply with the keyword-spam policy.

## Graphic assets

| Dashboard field | File | Status and notes |
|---|---|---|
| Store icon | `icons/icon128.png` | Required 128 x 128 PNG packaged in the ZIP. The current artwork is usable; Google's transparent-padding guidance should be treated as a visual-quality recommendation and rechecked in the dashboard preview. |
| Small promo tile | `docs/store-assets/chrome-small-promo-440x280.png` | Required 440 x 280 PNG. Text-free full-bleed tile: the bundled otter illustration beside the current extension icon. |
| Marquee promo | `docs/store-assets/chrome-marquee-1400x560.png` | Optional 1400 x 560 PNG for featured placements: the same brand scene with the wordmark and the feature tagline. The identical file fills the Microsoft Edge Large promotional tile slot, which uses the same dimensions. |
| Screenshot 1 | `docs/store-assets/screenshot-1-request-detail-1280x800.png` | Required screenshot set; headline band over an unscaled synthetic capture: 503 request and response headers. |
| Screenshot 2 | `docs/store-assets/screenshot-2-timeline-1280x800.png` | Synthetic traffic filtered by a selected timeline range. |
| Screenshot 3 | `docs/store-assets/screenshot-3-websocket-1280x800.png` | Synthetic WebSocket messages, search results, and expanded JSON. |
| Screenshot 4 | `docs/store-assets/screenshot-4-sanitized-export-1280x800.png` | Sanitized HAR export shown as the safe default. |
| Marquee promo tile | Not prepared | Optional 1400 x 560 asset; not needed for the first submission. |
| YouTube video | Not supplied | Optional; the screenshots and deterministic test path are sufficient for the first review. |

The four screenshots use only deterministic `.test` sample data and contain no real browsing history, credentials, customer traffic, private account UI, store UI, or review state. Machine-readable provenance and dimensions are recorded in `docs/store-assets/inventory.json` and enforced by `npm run store:check`. When the UI changes, `npm run store:screenshots` re-captures the panel view inside each composition; see [edge-addons-submission.md](edge-addons-submission.md) for what it keeps.

## Privacy practices

**Single-purpose description:** Network+ provides a local Google Chrome DevTools workbench for capturing, filtering, searching, comparing, inspecting, user-initiated exporting, and user-initiated re-sending of HTTP request and response evidence from the inspected page.

**Permission justification (`storage`):** Stores the user-selected System, Dark, or Light theme, the language for explanatory text (System, English, or Japanese), and boolean search preferences (scope checkboxes, case / whole-word / regular-expression options, and the Matches only state) in `chrome.storage.local` so these settings persist between DevTools sessions. This permission is not used to store search keyword text, captured URLs, headers, request bodies, response bodies, cookies, or request records.

**Optional permission justification (`scripting` and site access):** Resend requests access to the specific HTTP or HTTPS site only when the user asks to send a request. An isolated script in the inspected document preserves the selected browser session without exposing the request to page scripts. Destinations must be the current origin and redirects are blocked.

**Remote code answer:** `No, I am not using remote code.`

All executable JavaScript and CSS are included in the uploaded package. The Manifest V3 CSP allows scripts and objects only from the extension package.

### Data-use disclosure

Do not select a no-data answer merely because processing remains on the device. Chrome's User Data FAQ explicitly requires disclosure for local-only processing and identifies domains, URLs, HTTP requests and responses, and cookies as user data.

The user deliberately opens the Network+ DevTools panel to inspect traffic; The packaged background worker opens the offline workspace and manages the pop-out window. Request inspection runs in DevTools at the user’s direction. If the live dashboard or reviewer determines that a separate prominent in-product disclosure and consent step is required, pause the submission and add that behavior in a newly versioned extension package. A store description or privacy-policy link alone does not satisfy a required in-product disclosure.

Use the current dashboard labels and apply this conservative mapping:

| Dashboard decision | Recommended answer |
|---|---|
| Data types | Select at least the categories corresponding to `Web history` and `Website content`. Because inspected request and response values can also contain authentication, personal, communication, user-generated, financial, health, or location information, select each current dashboard category whose definition covers values visible in arbitrary HTTP traffic; do not claim that Network+ can technically exclude those values before local inspection. |
| Purpose | Provide the extension's visible network-inspection, search, comparison, retention, clipboard, and export features at the user's direction. |
| Developer collection | Captured traffic is not sent to or stored in developer-controlled systems. The developer can read bug reports users submit through Google Forms. |
| Third-party transfer | Captured traffic stays on the device. The toolbar's optional bug report link opens Google Forms with only the selected display language, Network+ version, browser name and major version, and OS family when available. |
| Persistent storage | UI preferences and named filter configuration only. Captured request and response records, headers, bodies, cookies, and search results are not persisted by Network+. |
| User-created output | Clipboard payloads and HAR files are created only after a user action. Sanitized output is the default; full output is never the default, is always labelled as unsanitized, and requires a warning and one-time confirmation for HAR export and for full body copies. |
| Human access | Maintainers can read reports that users choose to submit through Google Forms or post as public GitHub issues. Captured traffic stays local. |
| Sale or advertising use | None. Data is not sold, used for creditworthiness, or used for personalized, retargeted, or interest-based advertising. |
| Limited-use certification | Certify only after confirming that the live statements match the submitted version. The repository behavior is designed to satisfy allowed-use, allowed-transfer, prohibited-advertising, and prohibited-human-access limits. |

**Privacy policy URL:** https://github.com/Studio344/network-plus-extension/blob/main/docs/privacy.md

The policy URL must be opened in a signed-out browser after these changes are merged and before it is entered in the dashboard.

### Optional support links and payments

The Network+ brand button in the toolbar (the mark with the pixel otter and coffee cup) opens a local Support dialog with user-activated links to https://github.com/sponsors/himiyosh and https://himiyosh.gumroad.com/coffee. It does not embed a payment form, add affiliate codes, gate functionality, transmit captured traffic, or receive payment, card, or account data. Every feature remains free. Record these facts in reviewer notes so the optional donation routes are not mistaken for paid extension functionality. Final policy acceptance is determined by Chrome Web Store review.

## Distribution recommendation

- **Visibility:** `Public`
- **Regions:** `All regions`, unless the owner has a legal, support, or policy reason to exclude a market.
- **Pricing:** Free; no feature requires payment.
- **Publishing:** Prefer deferred publishing for the first submission. After approval, verify the listing, privacy text, screenshots, and install flow before manually publishing within the dashboard's allowed staging window.

The owner must make the final external distribution decision. Private, unlisted, and public items are all subject to Chrome Web Store review and policy requirements.

## Test instructions

For this release, use the reviewed ZIP to open large HARs in DevTools and the pop-out. Confirm the expected request count, row order, and final response content. While a live response is held, check that the pending request appears and updates in place on completion. From the browser’s New Tab, choose `Open HAR or SAZ` from the Network+ toolbar menu to open the separate workspace for saved captures.

No account, credentials, subscription, remote service, or live customer traffic is required.

1. Use the exact ZIP identified under Upload artifact. For local reproduction, extract it into a new folder, open `chrome://extensions/`, enable Developer mode, choose `Load unpacked`, and select the extracted folder. A ZIP file itself is not selected by `Load unpacked`.
2. Open a local blank page such as `data:text/html,<title>Network%2B%20certification</title>`, open Google Chrome DevTools, and select the `Network+` panel.
3. With no captured requests, select `Explore sample capture`. Verify that exactly three synthetic requests appear: a 200 GET to `api.network-plus.test`, a 503 POST to `checkout.network-plus.test`, and a 304 GET to `static.network-plus.test`. The status must state `No network traffic was sent.` and that live recording is paused.
4. Select the 503 `POST /v1/orders/preview` request. Open the Response `Timing` tab and verify a total duration of 2,450 ms, with `Wait (TTFB)` at 2,200 ms as the dominant phase. Open `What do the timing phases mean?` and verify that the guidance says browser timing does not prove packet loss, cabling or RF faults, or a definitive server root cause.
5. Select `Sample guide`. Before selecting `Reveal evidence`, verify that only four investigation questions are shown. Select `Reveal evidence` and verify the failed request, HTTP 503, 2,450 ms total, `Wait (TTFB) · 2,200 ms`, `Retry-After: 30 seconds`, and the browser-evidence limitation.
6. Select the export action, then select `Export sanitized HAR`. Verify that `network-plus-sanitized.har` is downloaded only after the user action and that the HAR records the sanitization policy. Do not select full output for routine review evidence.
7. Select `Clear`. Verify that the sample rows and details disappear, recording returns to its prior state, and `Undo clear` is offered for 10 seconds. Select `Undo clear` once to restore the bounded snapshot, then select `Clear` again to exit sample mode.
8. Select the Network+ brand button in the toolbar (the mark with the pixel otter and coffee cup). Verify that the Support dialog opens, lists the GitHub Sponsors and Gumroad Coffee links, states that Network+ sends them no data, contains no payment form, and issues no network request when opened. Verify that each option exposes one user-activated action that opens its page in a browser tab, that no clipboard write occurs, and that `Esc` or `Close` returns focus to the brand button.
9. Open the browser toolbar menu and switch between English and Japanese. Choose `Report a problem` and verify that Google Forms opens with the available extension, browser, and OS details and one required description field. This optional check requires access to Google Forms. Leave the form unsubmitted. A copy installed from a store also shows `Write a review`, which opens this listing; an unpacked copy does not.

## Updating an already-listed item

The sections above describe a first submission. When a Chrome Web Store item already exists for this extension, the work is a package update against that item: the account prerequisites are already satisfied and no new item is created.

- The `manifest.json` version must be strictly higher than the version the store currently carries. v1.29.0 is higher than v1.28.0; the operator must still confirm the current store version before upload, and the release workflow refuses to publish a version that already has a GitHub release, so a version cannot be silently reused.
- After publication, upload `network-plus-extension-1.29.0.zip` obtained from the trusted release route as a new package on the existing item, and compare the complete 64-character SHA-256 recorded above against the downloaded file before submitting.
- Re-check the listing text, screenshots, and privacy answers against this dossier. The listing is not versioned in the dashboard, so a stale screenshot or description stays live until it is replaced; the four 1280 x 800 screenshots in `docs/store-assets/` show the current inspector, timeline, WebSocket messages, and sanitized export using synthetic traffic. Compare the live detailed description with this dossier every release, since portal text remains unchanged until separately edited. The image swap itself is scripted: `npm run store:pages -- chrome` compares each listing image with `docs/store-assets/`, replaces only the ones that differ, and saves a draft, submitting nothing. It runs on the operator's machine, not in CI. The slot-by-slot procedure below remains the fallback when a console changes shape under it.
- An update is a fresh review. Distribution and visibility settings carry over from the existing item unless the operator changes them, and the previously reviewed package stays live until the new one is approved.
- Field labels and the navigation path for package updates must be confirmed in the live dashboard, which can change independently of this repository.

## Automated submission

`npm run store:submit -- --store chrome` uploads the packaged archive as a new package on the existing item and submits it for review through the Chrome Web Store API. The `Submit to Stores` workflow does not run on a GitHub release event. `Publish Release` calls it for both stores right after it creates a new release, as a draft only when `docs/store-assets/` changed since the previous release. To retry or finish a draft, dispatch it manually on the verified release tag for this store.

Before uploading anything, the script rebuilds the archive and compares its SHA-256 against the digest recorded in this dossier. A mismatch aborts the run, so the store can only receive bytes that passed review here.

### Credentials

The workflow reads four repository secrets and never writes their values to the log. The OAuth client is created in Google Cloud with the Chrome Web Store API enabled, and the refresh token is obtained once for the account that owns the item.

| Secret | Where it comes from |
|---|---|
| `CHROME_ITEM_ID` | The item ID of the existing Chrome Web Store item |
| `CHROME_CLIENT_ID` | OAuth client ID |
| `CHROME_CLIENT_SECRET` | OAuth client secret |
| `CHROME_REFRESH_TOKEN` | Refresh token issued for the `https://www.googleapis.com/auth/chromewebstore` scope |

The secrets belong to the `store-submission` GitHub Actions environment. Adding a required reviewer to that environment makes every submission wait for a human approval; leaving it without rules lets the workflow submit unattended.

### Obtaining the refresh token

The published guide's "Testing your OAuth application" section still walks through the out-of-band redirect (`redirect_uri=urn:ietf:wg:oauth:2.0:oob`). Google retired that flow, so an OAuth client created today is refused by it. A Desktop App client accepts a loopback redirect instead, which is what `scripts/chrome-refresh-token.js` uses.

Run it on an operator machine, never in CI:

```
node scripts/chrome-refresh-token.js
```

Enter the OAuth client ID and secret at the prompts. The secret is typed with echo disabled. The helper listens on a free loopback port, prints the consent URL, waits for the redirect, exchanges the code, and prints only the refresh token. Sign in as the account that owns the Chrome Web Store item; that can be a different account from the one that owns the Google Cloud project. The account also needs 2-Step Verification enabled, which the Chrome Web Store requires of any developer publishing through the API.

Google returns a refresh token only when offline access is requested and the consent is fresh, so the helper forces both. If it still reports no refresh token, revoke the app under `https://myaccount.google.com/permissions` and run it again.

### Failure modes the operator must expect

- `ITEM_PENDING_REVIEW` means the upload landed but an earlier submission still occupies the review queue. The run reports it and does not treat it as a failure, but nothing was submitted and the publish has to be repeated once the queue clears.
- `NOT_FOUND` on upload means the item ID is wrong; retrying cannot fix it.
- A refresh token stops working if the OAuth client is deleted, its secret is rotated, or the grant is revoked. The run then fails at token exchange, before anything is uploaded.
- A successful publish submits the item for review. It does not mean the new version is live.

## Final operator checklist

- Confirm the developer account owner, publisher name, verified email, and one-time registration fee in the live dashboard.
- Download the release ZIP from the trusted route and match its exact size and SHA-256 before upload.
- Upload the ZIP, 128 x 128 icon, required 440 x 280 promo tile, optional 1400 x 560 marquee, and four 1280 x 800 screenshots.
- Paste the reviewed listing, single-purpose statement, permission justification, remote-code answer, data-use declarations, privacy URL, distribution choice, and test instructions.
- Open the privacy URL signed out and verify that it describes both Chrome and Edge accurately.
- Preview the listing at desktop and reduced image sizes. Confirm that no image looks like a browser control or contains illegible text.
- Save the draft and perform a final consistency review before selecting `Submit for Review`.
- Do not claim publication, certification, review success, or a store URL until the dashboard provides verifiable evidence.

## Source record

| Official source | Accessed | Use in this dossier |
|---|---|---|
| [Register your developer account](https://developer.chrome.com/docs/webstore/register/) | 2026-08-14 | One-time fee, long-term owner email, agreement, and account prerequisites |
| [Publish in the Chrome Web Store](https://developer.chrome.com/docs/webstore/publish/) | 2026-08-14 | ZIP upload, listing/privacy/distribution/test tabs, review submission, and deferred publishing |
| [Supplying Images](https://developer.chrome.com/docs/webstore/images/) | 2026-08-14 | Required 128 x 128 icon, 440 x 280 small promo tile, screenshot dimensions, and image-design guidance |
| [Fill out the privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy/) | 2026-08-14 | Single purpose, minimum-permission justification, remote-code declaration, data-use certification, and privacy URL |
| [User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq/) | 2026-08-14 | Local-only processing disclosure and web-browsing/content examples |
| [User Data Policy](https://developer.chrome.com/docs/webstore/user_data/) | 2026-08-14 | Limited-use, transfer, advertising, and human-access restrictions |
| [Accepting Payment From Users](https://developer.chrome.com/docs/webstore/program-policies/accepting-payment/) | 2026-08-14 | Payment transparency and user-action boundaries for optional support links |
