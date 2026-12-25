# Network+ Web

Network+ Web is the Network+ panel served as a static web page. It opens a saved HAR, SAZ or Playwright trace file in
the browser tab, with nothing to install. It does not record live traffic; that remains the extension's job.

Status: built. The build and trace-conversion suites pass. The real-browser suite (`tests/web-browser.test.js`) was
written where no browser could be started, so until it has passed once in CI the drop, export, no-request and 375 px
checks are unverified and no screenshots exist. **Not published.** GitHub Pages is not enabled.

## How it is built

`npm run web:build` writes the site to `dist/web` (ignored by Git).

| In the site | Source | Notes |
| --- | --- | --- |
| `index.html` | `panel.html` plus `web/landing.html` | The build adds a content security policy, the web stylesheet, the landing markup and three script tags, and replaces the page title. Nothing else in `panel.html` changes. |
| `panel.js`, `panel.css`, `payload-search.js`, `diagnostics.js`, `vendor/fflate.js`, `icons/`, `assets/` | The extension's own files | Copied byte for byte. There is one copy of the panel in Git. |
| `web-boot.js` | `web/web-boot.js` | Runs before `panel.js`. Provides the `chrome` name the panel expects and selects its saved-capture mode (`?view=offline`). |
| `web-app.js`, `web.css` | `web/` | Landing, language switch, drag and drop, and file intake. |
| `trace-import.js` | `web/trace-import.js` | Converts a Playwright `trace.zip` to HAR in memory. |

The build fails if `panel.html` loses one of the anchors it edits, so a panel change cannot silently drop the policy or
the bootstrap. `web/` is not part of the extension package.

Files reach the panel through the same hidden file input its Import button uses. Drop, the file picker and a converted
trace therefore share the panel's import pipeline, limits, search, filters and sanitized export.

## No upload

The page ships this policy in a `<meta>` tag (GitHub Pages cannot set response headers):

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
media-src data: blob:; font-src data:; worker-src 'self'; connect-src 'none'; object-src 'none';
form-action 'none'; base-uri 'none'
```

`connect-src 'none'` makes the browser refuse fetch, XHR, WebSocket, EventSource and beacon requests from the page.
The site contains no analytics, advertising or third-party resource. `tests/web-browser.test.js` is written to record
every request a real browser makes while it loads the site, opens captures and exports, to fail on anything other than
a `GET` for one of the site's own files, and to confirm that fetch, XHR, WebSocket, beacon and image requests to a
second origin never arrive.

What the policy does not do:

- A policy in a `<meta>` tag cannot set `frame-ancestors`, so another site can show this one in a frame. A file dropped
  there still stays in this site's origin; the framing page cannot read it.
- It does not extend to the search worker (`payload-search.js`), which a browser governs by the worker file's own
  response headers. The worker contains no network code.
- It does not govern links. The landing links to the two stores and this repository, and the panel's optional Support
  dialog links to GitHub Sponsors and Gumroad, exactly as in the extension. Each opens in a new tab only when selected.

Whether the Support dialog belongs on the public site is an open owner decision; the panel ships unchanged here.

## Playwright traces

A trace archive keeps its network log as newline-delimited JSON in `*.network` entries. Each `resource-snapshot` line
wraps a HAR entry, and `_sha1` on `response.content` and `request.postData` names a file under `resources/`. The
converter rebuilds a HAR 1.2 document from those and hands it to the panel's HAR import.

Limits: 512 MiB archive, 256 MiB network log, 8 MiB per body, 128 MiB of bodies in total, 100,000 requests. A body over
a limit is left out with a note on the entry. Only network data is read; screenshots, DOM snapshots and the action log
are ignored.

The layout above is implemented from Playwright's trace format and covered by synthetic archives in
`tests/web-trace-import.test.js`. It has not yet been checked against an archive recorded by Playwright itself; do that
before the site is announced.

## Preview locally

```
npm run web:serve            # http://127.0.0.1:4173/
npm run web:serve -- --port 8080
```

To keep screenshots of each state from the browser suite:

```
NETWORK_PLUS_WEB_SHOTS=artifacts/web npm test -- --no-coverage tests/web-browser.test.js
```

## Publish

Publishing is a manual, owner-run step. Nothing below happens on merge.

1. Merge the change to `main` through the normal release flow.
2. Run the **Publish Network+ Web** workflow from `main` and type `publish` when asked. It builds the site and commits
   it to the `gh-pages` branch. It never force-pushes.
3. In the repository settings, open **Pages** and set the source to **Deploy from a branch**, branch `gh-pages`,
   folder `/ (root)`. This is needed once.
4. Open the address GitHub shows on that page and check, in Chrome or Edge and once at a 375 px wide window:
   - the landing loads in English and Japanese;
   - dropping a HAR, a SAZ and a Playwright `trace.zip` each lists the requests;
   - search finds a request, and **Export sanitized HAR** downloads a file without the capture's secrets;
   - the browser's own Network panel shows only `GET` requests for this site's files;
   - nothing scrolls sideways at 375 px.

The workflow installs no dependency: the build uses Node.js built-ins only, so no third-party code runs beside the
token that can write to the repository.

Why a branch and not the Pages artifact actions: every action in this repository is pinned to a commit, and the
commits for `actions/upload-pages-artifact` and `actions/deploy-pages` could not be looked up when this was written.
The trade-off is permissions. This route needs `contents: write` in the one publishing job; the artifact route needs
`pages: write` and `id-token: write` instead and cannot write to the repository. Switching is an owner choice: pin
those two actions, replace the publish step, and set the Pages source to **GitHub Actions**.

After the site is live, add its address to the README and the store listings, and reword the changelog entry, which
currently says the site is not published.
