DRAFT. Not ready to post. Every statement about DevTools below is unverified until the steps in [har-export-reasons.md](har-export-reasons.md) are done. Delete this paragraph before posting.

Title: `DevTools: exported HAR does not say why a cookie was blocked or which CORS check failed`

The Network panel shows why the browser blocked a cookie, and which CORS check failed. A HAR exported from the same panel does not. The person who receives the HAR has to guess the cause from the headers.

**Steps to reproduce**

Tested in REPLACE_WITH_CHROME_VERSION on REPLACE_WITH_OS.

1. Save the attached `har-reasons-repro.js` and run `node har-reasons-repro.js`. It serves a synthetic page on `http://localhost:8801` and an API on `http://127.0.0.1:8802`.
2. Open `http://127.0.0.1:8802/set`. This stores a `SameSite=Strict` cookie.
3. Open a new tab, open DevTools, and select the Network panel.
4. Open `http://localhost:8801/` in that tab.
5. Export the HAR, once sanitized and once with sensitive data.

**What the Network panel shows**

REPLACE_WITH_OBSERVED_PANEL_TEXT

| Request | Network panel |
| --- | --- |
| `http://localhost:8801/` | The cookie `rejected` was not stored, with the reason |
| `http://127.0.0.1:8802/whoami` | The cookie `session` was not sent, with the reason |
| `http://127.0.0.1:8802/no-cors-header` | Status "CORS error", with the reason |

**What the HAR contains**

REPLACE_WITH_OBSERVED_HAR_EXCERPTS

| Request | HAR |
| --- | --- |
| `http://localhost:8801/` | `response.cookies` lists `accepted` and `rejected` in the same way. Nothing says that `rejected` was not stored |
| `http://127.0.0.1:8802/whoami` | `request.cookies` is empty. Nothing says that a cookie was held back |
| `http://127.0.0.1:8802/no-cors-header` | `response.status` is 200 and `response._error` is `net::ERR_FAILED`. Nothing says that CORS was the cause |

REPLACE_WITH_GREP_RESULT_OR_DELETE_THE_NEXT_SENTENCE

Searching both files for `SameSiteStrict`, `SameSiteNoneInsecure`, `MissingAllowOriginHeader`, `blockedReasons` and `corsError` finds nothing.

**Proposal**

Write the reasons that DevTools already has into the HAR, as custom fields. The names follow the DevTools protocol, so no new vocabulary is needed.

```json
{
  "request": {
    "_blockedCookies": [
      { "blockedReasons": ["SameSiteStrict"], "cookie": { "name": "session", "path": "/", "domain": "127.0.0.1" } }
    ]
  },
  "response": {
    "_error": "net::ERR_FAILED",
    "_corsErrorStatus": { "corsError": "MissingAllowOriginHeader", "failedParameter": "" },
    "_blockedCookies": [
      {
        "blockedReasons": ["SameSiteNoneInsecure"],
        "cookieLine": "rejected=1; SameSite=None; Path=/",
        "cookie": { "name": "rejected", "path": "/" }
      }
    ]
  }
}
```

- `request._blockedCookies`: cookies that were not sent, each with its reasons.
- `response._blockedCookies`: cookies that were not stored, each with its reasons and the raw `Set-Cookie` line.
- `response._corsErrorStatus`: the failed CORS check and its parameter.

Each field is written only when it applies. Existing fields do not change. `request.cookies` still lists only the cookies that were sent, so tools that read HAR today see no difference.

If only one part is possible, `_corsErrorStatus` helps most. It is one small field and it holds no secret.

**Privacy**

A sanitized export should carry the cookie name and the reasons, and leave out the cookie value and the raw `Set-Cookie` line. An export with sensitive data can carry all of them.

**Why this matters**

HAR files are how people hand a network problem to someone else. Cookie and CORS failures are common in such reports. Today the receiver sees a 200 response with `net::ERR_FAILED`, or a missing cookie, and has to work out the cause again. The browser already knew it.

I maintain a DevTools extension that reads HAR entries. For a CORS failure it compares the `Origin` request header with `Access-Control-Allow-Origin` and marks the result as a guess. It has no diagnosis for a blocked cookie. When a sign-in redirect repeats, it can only tell the user to check `SameSite`, `Secure` and `Domain`.

**Why this looks like a small change**

REPLACE_WITH_VERIFIED_SOURCE_LINKS

- The HAR entry is built in `front_end/models/har/Log.ts`, which already adds custom fields such as `_error` and `_initiator`.
- `NetworkRequest` already exposes the blocked request cookies, the blocked response cookies and the CORS error status. The Network panel reads them.
- No change to the DevTools protocol or to the browser is needed.

**Related**

REPLACE_WITH_RELATED_ISSUES_OR_DELETE_THIS_SECTION
