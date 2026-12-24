DevTools extensions hear about a request only when it has finished, through `chrome.devtools.network.onRequestFinished`. No event says that a request has started. A slow response is reported late, and an open event stream is not reported until it closes.

`getHAR()` does list requests that are still running. To show them, an extension has to call it again and again, and guess which entry belongs to which request, because the entries have no id.

**Proposal**

1. **A stable request id** on the `Request` objects that `onRequestFinished` delivers and `getHAR()` returns. Every object for the same request carries the same id.
2. **An `onRequestStarted` event** that delivers a `Request` with that id when DevTools first sees the request.

```ts
// Names are only examples.
interface Request {
  readonly requestId: number;
}
interface Network {
  readonly onRequestStarted: Event<(request: Request) => void>;
}
```

With both, an extension can add a row when a request starts and complete the same row when it finishes. If only one is possible, the id helps more: polling can stand in for the event, but nothing can stand in for the id.

**What happens today**

I measured this in Chrome 159.0.8154.113 and Edge 159.0.4402.72 on macOS (Apple M6), in headless mode, with a local test page. Both browsers behaved the same way:

- **No event while a request runs.** A response that took 3 seconds was reported after 3.0 seconds. An `EventSource` that stayed open for 20 seconds was reported only after the page closed it.
- **`getHAR()` has the data, but does not say what is still running.** It listed the same requests within 3 ms of their start. Once the response headers have arrived, nothing in an entry says that the request is still running. Only a failed or cancelled request is marked, in `response._error`.
- **No field identifies a request.** The best key is the URL, the method and `startedDateTime`. For ten identical requests sent at once, that gave one or two different keys.
- **Every call returns the whole log.** With 1,000 finished requests, one `getHAR()` call took 17 to 21 ms and returned more than 2 MB of JSON. With 5,000 requests it took 86 to 110 ms and returned 11 MB. These are medians of 15 calls, from two runs per browser.

**Why not another extension API?**

- `chrome.debugger` can receive such events through the DevTools protocol. But users are warned at install time that the extension can "Read and change all your data on all websites", and while it is attached, every window of the browser profile shows a warning bar.
- `chrome.webRequest` has a start event and a request id. But it needs access to the inspected sites, it cannot read response bodies, and its id does not appear in `chrome.devtools.network`.

**Why this looks like a small change**

- DevTools has the event. `NetworkManager` already dispatches `RequestStarted`, but `ExtensionServer` forwards only `RequestFinished`.
- DevTools has the id. `ExtensionServer` numbers every request that it hands to extensions, and `getContent()` uses that number. The client API removes it from `getHAR()` entries, and a test checks that the internal `_requestId` stays hidden. So I am asking for a documented property, not for that field.

Source, on main as of 2026-12-24:

- `RequestStarted` in `NetworkManager`: https://chromium.googlesource.com/devtools/devtools-frontend/+/8c47c2edc88540741dba5984224fc056c79fc209/front_end/core/sdk/NetworkManager.ts#1512
- `RequestFinished` in `ExtensionServer`: https://chromium.googlesource.com/devtools/devtools-frontend/+/8c47c2edc88540741dba5984224fc056c79fc209/front_end/panels/common/ExtensionServer.ts#1686
- The client API removes the id: https://chromium.googlesource.com/devtools/devtools-frontend/+/8c47c2edc88540741dba5984224fc056c79fc209/front_end/models/extensions/ExtensionAPI.ts#637
- The test: https://chromium.googlesource.com/devtools/devtools-frontend/+/8c47c2edc88540741dba5984224fc056c79fc209/front_end/panels/common/ExtensionServer.test.ts#4480

**Details to settle**

- `onRequestStarted` needs the same access checks as `onRequestFinished`.
- When it fires, the response fields are still empty and there is no body to read yet.
- DevTools' own number fits better than the protocol's request id, because all hops of a redirect share one protocol id.
- The id should stay the same when the URL changes, and also when DevTools drops a running request from its list, for example because the page navigates. DevTools' own number alone does not guarantee that: change https://crrev.com/c/8564090 discards all numbers on every URL change. Keeping the public id in a separate `WeakMap` would avoid this.
- Exported HAR files do not have to change.

**Not part of this request**

Events for headers, data chunks, WebSocket frames or server-sent events, and access to a body that is still arriving.

**Related issues**

- https://issues.chromium.org/issues/REPLACE_WITH_ISSUE_NUMBER reports that `getContent()` fails after a URL change, because DevTools forgets which request a number belongs to. The fix suggested there discards the numbers of requests that are no longer listed, so it does not keep the id stable either.
- https://issues.chromium.org/issues/573244956 describes a related gap: the open-resource handler gets only a URL and a type, so an extension cannot tell which request the user clicked. Change https://crrev.com/c/8564090 adds the HAR entry, but that entry has no id either, so the extension still has to guess which of its own rows it belongs to.
- https://issues.chromium.org/issues/41470496 asked for WebSocket frames in this API, and https://issues.chromium.org/issues/398887932 reported that `getHAR()` lists no WebSocket entries. Both are closed, and this request does not repeat them.
