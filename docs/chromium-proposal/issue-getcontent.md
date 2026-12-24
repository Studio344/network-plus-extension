**Chrome Version:** 159.0.8154.113 (Edge 159.0.4402.72 behaves the same)

**OS:** macOS on arm64 (Darwin 27.2.0)

When a page changes its URL without loading a new document, for example with `history.pushState()`, the `Request` objects that a DevTools extension already has stop working. `Request.getContent()` from `chrome.devtools.network` returns nothing for them, although DevTools still lists these requests and still has their bodies. New `getHAR()` entries for the same requests fail in the same way.

Single-page apps change the URL on every in-app navigation. An extension that shows response bodies therefore has to copy every body as soon as it arrives, even if the user never opens it.

**What steps will reproduce the problem?**

1. Save the three attached files in one folder. In `chrome://extensions`, turn on Developer mode and load that folder with "Load unpacked". The extension asks for no permissions.
2. Open https://example.com in a new tab.
3. Open DevTools on that tab and look at the Console.

The extension starts by itself when DevTools opens. It fetches three URLs from the page, reads the three bodies, calls `history.pushState()` in the page, and reads the bodies again. It prints one message to the page's console. The message starts with `REPRODUCED` and contains the table below.

**What is the expected result?**

`getContent()` returns the three bodies after `pushState()` too. The documentation points extensions to `getContent()` because HAR entries leave out the bodies "for efficiency reasons", and it sets no time limit for the call.

**What happens instead?**

After `pushState()`, `getContent()` returns none of the three bodies. It fails on the `Request` objects that `onRequestFinished` delivered earlier, and also on new `getHAR()` entries for the same requests:

```
bodies  callback received       getContent() before/after pushState
3 of 3  (<577 characters>, "")  before: Request objects (control)
0 of 3  (undefined, undefined)  after: the same Request objects
0 of 3  (undefined, undefined)  after: getHAR() entries for them
3 of 3  (<577 characters>, "")  after: getResources() entries (control)
1 of 1  (<577 characters>, "")  after: a new request (control)
```

The last two rows are checks. `inspectedWindow.getResources()` still returns the three bodies, so DevTools has them, and `getContent()` works for a request made after the change. `getResources()` is not a substitute, though: it has one entry per URL, so it cannot tell apart several requests to the same URL.

Where the body is missing, the callback receives `undefined` twice and `chrome.runtime.lastError` is not set. Without a callback, the promise rejects with "DevTools API encountered an error".

**Additional information**

All results in this report come from automated headless runs of Chrome 159.0.8154.113 and Edge 159.0.4402.72.

Other triggers: `replaceState()`, a fragment change, `history.back()` after a `pushState()`, and `pushState()` with the current URL. With "Keep log" on ("Preserve log" in older versions), a reload and a navigation to another document have the same effect on the requests that DevTools keeps in its list.

**Cause**

`ExtensionServer` keeps two maps: `requests` (id to request) and `requestIds` (request to id). When the URL changes, `inspectedURLChanged()` empties `requests` but not `requestIds`. After that:

- `getContent()` on an existing `Request` looks for its id in `requests`, finds nothing and returns `E_NOTFOUND`.
- `getHAR()` calls `requestId()` for every request. If the request already had an id, `requestId()` returns the old one without adding the request to `requests` again, so the new entry fails in the same way.

The same mismatch leaks memory, because nothing removes entries from `requestIds`. With "Keep log" off, DevTools drops its old requests when a new document loads, but this map still holds them. After one navigation and a forced garbage collection, 20 of 20 old requests were still in memory. With the fix below, none were.

This does not look like a recent regression. DevTools has emptied `requests` on a URL change since 2011, when it was called `_resources`: https://github.com/WebKit/WebKit/commit/77e701b3d0e163a626bc8f9d63d804a1a08b1ae5

Source, on main as of 2026-12-24:

- `inspectedURLChanged()`: https://chromium.googlesource.com/devtools/devtools-frontend/+/8c47c2edc88540741dba5984224fc056c79fc209/front_end/panels/common/ExtensionServer.ts#657
- `onGetRequestContent()`: https://chromium.googlesource.com/devtools/devtools-frontend/+/8c47c2edc88540741dba5984224fc056c79fc209/front_end/panels/common/ExtensionServer.ts#1468
- `requestId()`: https://chromium.googlesource.com/devtools/devtools-frontend/+/8c47c2edc88540741dba5984224fc056c79fc209/front_end/panels/common/ExtensionServer.ts#1561

**Possible fix**

On a URL change, keep the requests that the network log still lists, and remove the others from both maps:

```diff
 // inspectedURLChanged()
-    this.requests = new Map();
+    queueMicrotask(() => this.#forgetUnlistedRequests());

+  #forgetUnlistedRequests(): void {
+    const listed = new Set<TextUtils.ContentProvider.ContentProvider>(Logs.NetworkLog.NetworkLog.instance().requests());
+    for (const [id, request] of this.requests) {
+      if (!listed.has(request)) {
+        this.requests.delete(id);
+        this.requestIds.delete(request);
+      }
+    }
+  }
```

The microtask is there for real navigations. When a new document loads, the log is updated just after this event, in the same synchronous call.

I have not built DevTools with this change. I tried the same logic by patching the running front end, with 20 finished requests in the log:

- After `pushState()`, and after a reload or a navigation with "Keep log" on, `getContent()` returned 20 of 20 bodies, on the earlier `Request` objects and on new `getHAR()` entries. Without the patch it returned none.
- After a reload or a navigation with "Keep log" off, the old requests were gone from both maps and from memory. `getContent()` still returned nothing for them, as it does today.
- "Clear network log" behaved as before: the bodies of cleared requests can be read until the next URL change, but not after it.

The access check stays as it is: `getContent()` still checks on every call whether the extension may read the request.

**Related issues**

- https://issues.chromium.org/issues/40710820 (2020) has the same cause. It describes a race during page load. The reporter attached an extension that showed the error every time for them, but a tester did not see it. The issue was closed in 2025 for lack of capacity, without a fix.
- The open change https://crrev.com/c/8564090 for https://issues.chromium.org/issues/573244956 also empties `requestIds` on a URL change. Its description already names the stale ids and `history.pushState()`. I tried that effect in the running front end: new `getHAR()` entries then work, but every `Request` object that the extension already has still fails.
- https://issues.chromium.org/issues/455600248 is a different problem. There, the Network panel itself has no body.
