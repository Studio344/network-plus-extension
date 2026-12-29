'use strict';

// Diagnosis rules: name the likely cause of a failed or slow request from the
// evidence a capture holds. This file is pure: no DOM, no storage, no network.
// A finding carries only an ID, a confidence and short facts (an error code, a
// status, a header name, a host, a count). It never carries captured free
// text, a query, a header value or a body, so showing one reveals nothing new.
// The words for each ID live in panel.js (UI_TEXT), in both languages.
(function (publish) {
  const LIKELY = 'likely';
  const POSSIBLE = 'possible';

  // [ID, category, error codes]. The first matching line wins, so a narrow
  // code comes before the family it belongs to.
  const ERROR_CODE_RULES = [
    ['dns-lookup', 'dns', /^ERR_(?:NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|DNS_[A-Z_]+|ICANN_NAME_COLLISION)$/],
    ['proxy-authentication', 'proxy', /^ERR_(?:UNEXPECTED_PROXY_AUTH|PROXY_AUTH_[A-Z_]+)$/],
    ['proxy-tunnel', 'proxy', /^ERR_(?:TUNNEL_CONNECTION_FAILED|HTTPS_PROXY_TUNNEL_RESPONSE[A-Z_]*)$/],
    ['proxy-connection', 'proxy', /^ERR_(?:PROXY_[A-Z_]+|SOCKS_[A-Z_]+|PAC_[A-Z_]+|NO_SUPPORTED_PROXIES|MANDATORY_PROXY_CONFIGURATION_FAILED)$/],
    ['tls-certificate-date', 'tls', /^ERR_CERT_DATE_INVALID$/],
    ['tls-certificate-authority', 'tls', /^ERR_CERT_AUTHORITY_INVALID$/],
    ['tls-certificate-name', 'tls', /^ERR_CERT_COMMON_NAME_INVALID$/],
    ['tls-certificate', 'tls', /^ERR_CERT(?:IFICATE)?_[A-Z_]+$/],
    ['tls-client-certificate', 'tls', /^ERR_(?:SSL_CLIENT_AUTH_[A-Z_]+|BAD_SSL_CLIENT_AUTH_CERT)$/],
    ['tls-handshake', 'tls', /^ERR_(?:SSL_[A-Z0-9_]+|ECH_[A-Z_]+)$/],
    ['blocked-by-client', 'blocked', /^ERR_BLOCKED_BY_CLIENT$/],
    ['blocked-by-policy', 'blocked', /^ERR_BLOCKED_BY_ADMINISTRATOR$/],
    ['blocked-by-response', 'blocked', /^ERR_BLOCKED_BY_(?:RESPONSE|ORB)$/],
    ['timeout-connection', 'timeout', /^ERR_(?:CONNECTION_TIMED_OUT|TIMED_OUT)$/],
    ['connection-refused', 'connection', /^ERR_CONNECTION_REFUSED$/],
    // The last two: the body ended before its length or its last chunk.
    ['connection-dropped', 'connection', /^ERR_(?:CONNECTION_(?:RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH)$/],
    ['connection-failed', 'connection', /^ERR_(?:ADDRESS_UNREACHABLE|CONNECTION_FAILED)$/],
    ['offline', 'connection', /^ERR_INTERNET_DISCONNECTED$/],
    ['network-changed', 'connection', /^ERR_NETWORK_CHANGED$/],
    ['protocol-error', 'connection', /^ERR_(?:HTTP2|QUIC|SPDY)_[A-Z_]+$/],
    ['redirect-loop', 'redirect', /^ERR_TOO_MANY_REDIRECTS$/],
  ];

  const DIAGNOSIS_IDS = Object.freeze([
    ...ERROR_CODE_RULES.map(([id]) => id),
    'proxy-response',
    'captive-portal',
    'cors-blocked',
    'cors-preflight',
    'timeout-gateway',
    'timeout-request',
    'timeout-client',
    'server-error',
    'server-bad-gateway',
    'server-unavailable',
    'rate-limited',
    'auth-required',
    'access-denied',
    'auth-redirect',
    'auth-redirect-api',
    'auth-redirect-loop',
    'slow-dns',
    'slow-connect',
    'slow-server',
  ]);

  // Cloudflare's 520-530 range: 522 and 524 are timeouts, the rest say that
  // the CDN could not get a usable answer from the origin.
  const GATEWAY_TIMEOUT_STATUSES = new Set([504, 522, 524]);
  const BAD_GATEWAY_STATUSES = new Set([502, 520, 521, 523, 525, 526, 530]);
  const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

  // Fiddler answers for a server it could not reach and says so in the status text.
  const FIDDLER_FAILURES = [
    ['dns-lookup', 'dns', /^(?:\[?Fiddler\]?\s*-\s*)?DNS Lookup Failed$/i],
    ['connection-failed', 'connection', /^\[?Fiddler\]?\s*-\s*Connection Failed$/i],
    ['connection-dropped', 'connection', /^\[?Fiddler\]?\s*-\s*(?:Receive|Send) Failure$/i],
    ['proxy-connection', 'proxy', /^\[?Fiddler\]?\s*-\s*Gateway Connection Failed$/i],
  ];
  const PROXY_SERVER_PATTERN = /^(?:squid|zscaler|bluecoat|blue coat|mcafee web gateway|websense|forcepoint)\b/i;

  const SIGN_IN_HOSTS = new Set([
    'login.microsoftonline.com',
    'login.microsoftonline.us',
    'login.partner.microsoftonline.cn',
    'login.windows.net',
    'login.live.com',
    'accounts.google.com',
    'appleid.apple.com',
  ]);
  const SIGN_IN_HOST_SUFFIXES = [
    '.b2clogin.com',
    '.ciamlogin.com',
    '.okta.com',
    '.oktapreview.com',
    '.auth0.com',
    '.onelogin.com',
    '.pingidentity.com',
    '.pingone.com',
    '.duosecurity.com',
    '.amazoncognito.com',
    '.awsapps.com',
    '.cloudflareaccess.com',
  ];
  const SIGN_IN_PATH_PATTERN = /\/(?:login|log-in|logon|signin|sign-in|sso|saml2?|adfs|oauth2?|authorize|auth)(?:[/.]|$)/i;
  const SIGN_OUT_PATH_PATTERN = /\/(?:logout|log-out|logoff|signout|sign-out|signoff)(?:[/.]|$)/i;
  const LONG_POLL_PATTERN = /long-?poll|\/(?:poll|polling|comet|signalr|subscribe|events)(?:[/.?]|$)/i;
  // Schemes a browser answers by itself after a 401 or 407 asked for them.
  // Windows authentication may ask twice, and a redacted challenge may be one
  // of its steps. Basic and Digest ask once.
  const TWO_STEP_SCHEME_PATTERN = /\b(?:negotiate|ntlm|redacted)\b/i;
  const ONE_STEP_SCHEME_PATTERN = /(?:^|,\s*)(?:basic|digest)\b/i;

  const SLOW_DNS_MS = 1000;
  const SLOW_CONNECT_MS = 3000;
  const SLOW_SERVER_MS = 5000;
  const CLIENT_TIMEOUT_MS = 10 * 1000;
  // A long wait names the server only when it is most of the request.
  const WAIT_SHARE = 0.6;
  const HANDSHAKE_WINDOW_MS = 10 * 1000;
  const LOOP_WINDOW_MS = 60 * 1000;
  const LOOP_MIN_REDIRECTS = 3;

  function finding(id, category, confidence, evidence) {
    return { id, category, confidence, evidence };
  }

  function getHeaders(headers, name) {
    return (Array.isArray(headers) ? headers : [])
      .filter((header) => header && header.value != null && String(header.name || '').toLowerCase() === name)
      .map((header) => String(header.value).trim());
  }

  function getHeader(headers, name) {
    return getHeaders(headers, name)[0] || '';
  }

  function parseUrl(value, base) {
    if (typeof value !== 'string' || !value) return null;
    try {
      const url = new URL(value, base);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
    } catch (_error) {
      return null;
    }
  }

  // The origin a header names, or '' for "*", a redacted value and other text.
  function readOrigin(value) {
    if (value === 'null') return value;
    const url = parseUrl(value);
    return url ? url.origin : '';
  }

  function getStatus(row) {
    const status = Number(row.status);
    return Number.isInteger(status) && status > 0 ? status : 0;
  }

  // Only a code counts, since an imported HAR may hold any text there. Chromium
  // appends a reason to some codes (ERR_BLOCKED_BY_RESPONSE.NotSameOrigin).
  function getErrorCode(row) {
    const match = /^(?:net::)?(ERR_[A-Z0-9_]{1,64})(?:\.[A-Za-z]{1,80})?$/.exec(typeof row.failureReason === 'string' ? row.failureReason : '');
    return match ? match[1] : '';
  }

  function getPhase(row, name) {
    const value = row.timings ? row.timings[name] : -1;
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  function isPreflight(row) {
    return row.method === 'OPTIONS' && Boolean(getHeader(row.requestHeaders, 'access-control-request-method'));
  }

  function isApiCall(row) {
    if (row.resourceType) return row.resourceType === 'xhr' || row.resourceType === 'fetch';
    return getHeader(row.requestHeaders, 'sec-fetch-dest') === 'empty' ||
      getHeader(row.requestHeaders, 'x-requested-with').toLowerCase() === 'xmlhttprequest';
  }

  // Streams and long polls stay open on purpose; their duration is no symptom.
  function isLongLived(row) {
    return ['WS', 'SSE'].includes(row.method) || getStatus(row) === 101 ||
      ['eventsource', 'websocket', 'webtransport', 'media'].includes(row.resourceType) ||
      /^(?:text\/event-stream|multipart\/x-mixed-replace|application\/grpc|audio\/|video\/)/i.test(String(row.type || '')) ||
      LONG_POLL_PATTERN.test(String(row.url || ''));
  }

  function isSignInUrl(url) {
    const host = url.hostname.toLowerCase();
    return SIGN_IN_HOSTS.has(host) || SIGN_IN_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
      SIGN_IN_PATH_PATTERN.test(url.pathname);
  }

  // The sign-in page a request was sent to, or null. A step inside the sign-in
  // flow itself and a sign-out end on such a page by design.
  function getSignInTarget(row) {
    if (!REDIRECT_STATUSES.has(getStatus(row))) return null;
    const source = parseUrl(row.url);
    const target = source && parseUrl(row.redirectURL || getHeader(row.responseHeaders, 'location'), source);
    // An identity provider keeps its sign-out page next to its sign-in page.
    if (!target || !isSignInUrl(target) || SIGN_OUT_PATH_PATTERN.test(target.pathname)) return null;
    return isSignInUrl(source) || SIGN_OUT_PATH_PATTERN.test(source.pathname) ? null : target;
  }

  // A tunnel request names a host and a port, not a URL.
  function getEndpointKey(row) {
    const url = parseUrl(row.url);
    if (url) return String(row.method || '') + ' ' + url.origin + url.pathname;
    return row.method === 'CONNECT' && typeof row.url === 'string' && row.url ? 'CONNECT ' + row.url.toLowerCase() : '';
  }

  // Rules that compare requests read this index. It is built on first use, so
  // a diagnosis that needs one row alone costs nothing extra.
  function createDiagnosticContext(rows) {
    let index = null;
    return {
      getEndpointRows(row) {
        if (!index) {
          index = new Map();
          for (const candidate of Array.isArray(rows) ? rows : []) {
            const key = candidate ? getEndpointKey(candidate) : '';
            if (!key || !Number.isFinite(candidate.clientStartEpoch)) continue;
            if (!index.has(key)) index.set(key, []);
            index.get(key).push(candidate);
          }
        }
        return index.get(getEndpointKey(row)) || [];
      },
    };
  }

  // Milliseconds from one request to another, or NaN when a start is unknown:
  // a SAZ session without timers carries the time of the import.
  function getDelay(from, to) {
    return from._overviewUnknownStart || to._overviewUnknownStart ? NaN : to.clientStartEpoch - from.clientStartEpoch;
  }

  // Whether one request came soon after another. Requests of the same
  // millisecond, and sessions without timers, are told apart by their order.
  function isSoonAfter(from, to) {
    const delay = getDelay(from, to);
    return Number.isNaN(delay) || delay === 0 ? to.id > from.id : delay > 0 && delay <= HANDSHAKE_WINDOW_MS;
  }

  // Windows authentication answers 401 once or twice before it succeeds, and
  // Basic and Digest once: the client learns from the challenge what to send.
  // A proxy asks the same way with 407, and has let the request through once
  // any other answer follows. A missing or other challenge is no handshake.
  function isAuthenticationHandshake(row, status, context) {
    const proxy = status === 407;
    const challenges = getHeaders(row.responseHeaders, proxy ? 'proxy-authenticate' : 'www-authenticate');
    const twoSteps = challenges.some((value) => TWO_STEP_SCHEME_PATTERN.test(value));
    if (!twoSteps && !challenges.some((value) => ONE_STEP_SCHEME_PATTERN.test(value))) return false;
    const rows = context.getEndpointRows(row).filter((other) => other !== row);
    // A second Basic or Digest challenge rejects what the first one was sent.
    if (!twoSteps && rows.some((other) => getStatus(other) === status && isSoonAfter(other, row))) return false;
    return rows.some((other) => {
      const answer = getStatus(other);
      return (proxy ? answer && answer !== 407 : answer >= 200 && answer < 400) && isSoonAfter(row, other);
    });
  }

  function countSignInRedirects(row, context) {
    return context.getEndpointRows(row).filter((other) =>
      Math.abs(getDelay(row, other)) <= LOOP_WINDOW_MS && !isApiCall(other) && getSignInTarget(other),
    ).length;
  }

  // DevTools counts the whole time as blocked when no response arrived; other
  // tools count it as waiting.
  function gaveUpWithoutAnswer(row, status) {
    return !status && !isLongLived(row) && row.duration >= CLIENT_TIMEOUT_MS &&
      Math.max(getPhase(row, 'wait'), getPhase(row, 'blocked')) >= row.duration * WAIT_SHARE;
  }

  function diagnoseErrorCode(row, code, status, context) {
    const evidence = status ? { code, status } : { code };
    const rule = ERROR_CODE_RULES.find(([, , pattern]) => pattern.test(code));
    if (rule) return finding(rule[0], rule[1], LIKELY, evidence);
    // An error answer often lacks the CORS headers of a normal one, or has no
    // body. The status then says more than the browser's own error does.
    if (status >= 400) return diagnoseStatus(row, status, context);
    if (code === 'ERR_FAILED' && status) {
      // A CORS block keeps the status the server sent. Without the headers
      // that show the mismatch the cause stays unnamed. Browsers also send
      // Origin on a same-origin POST, which CORS does not cover.
      // The browser compares the two header values as text, so an allowed
      // origin with a trailing slash does not match.
      const sent = getHeader(row.requestHeaders, 'origin');
      const origin = readOrigin(sent);
      const allowed = getHeader(row.responseHeaders, 'access-control-allow-origin');
      if (origin && origin !== readOrigin(row.url) && (!allowed || (readOrigin(allowed) && allowed !== sent))) {
        return finding('cors-blocked', 'cors', LIKELY, { ...evidence, header: 'Access-Control-Allow-Origin' });
      }
    }
    if (code === 'ERR_ABORTED' && gaveUpWithoutAnswer(row, status)) {
      return finding('timeout-client', 'timeout', POSSIBLE, { ...evidence, durationMs: row.duration });
    }
    return null;
  }

  function diagnoseIntermediary(row, status, context) {
    if (status >= 500) {
      const failure = FIDDLER_FAILURES.find(([, , pattern]) => pattern.test(String(row.statusText || '').trim()));
      if (failure) return finding(failure[0], failure[1], LIKELY, { status });
    }
    if (status === 407) {
      return isAuthenticationHandshake(row, status, context) ? null : finding('proxy-authentication', 'proxy', LIKELY, { status });
    }
    if (status === 511) return finding('captive-portal', 'proxy', LIKELY, { status });
    if (status < 400) return null;
    if (row.method === 'CONNECT') return finding('proxy-tunnel', 'proxy', LIKELY, { status });
    if (getHeader(row.responseHeaders, 'x-squid-error')) {
      return finding('proxy-response', 'proxy', POSSIBLE, { status, header: 'X-Squid-Error' });
    }
    if (PROXY_SERVER_PATTERN.test(getHeader(row.responseHeaders, 'server'))) {
      return finding('proxy-response', 'proxy', POSSIBLE, { status, header: 'Server' });
    }
    return null;
  }

  function diagnoseStatus(row, status, context) {
    const intermediary = diagnoseIntermediary(row, status, context);
    // A 407 says nothing about the server, so no later rule reads it: a
    // preflight that the proxy first asked to sign in is no CORS failure.
    if (intermediary || status === 407) return intermediary;
    // Browsers refuse a redirected preflight and one without a 2xx status.
    if (isPreflight(row) && (status >= 400 || REDIRECT_STATUSES.has(status))) {
      return finding('cors-preflight', 'cors', LIKELY, { status });
    }
    if (GATEWAY_TIMEOUT_STATUSES.has(status)) return finding('timeout-gateway', 'timeout', LIKELY, { status });
    if (BAD_GATEWAY_STATUSES.has(status)) return finding('server-bad-gateway', 'server', LIKELY, { status });
    if (status === 503) {
      const retry = getHeader(row.responseHeaders, 'retry-after');
      return finding('server-unavailable', 'server', LIKELY, retry ? { status, header: 'Retry-After' } : { status });
    }
    if (status >= 500 && status < 600) return finding('server-error', 'server', LIKELY, { status });
    if (status === 408) return finding('timeout-request', 'timeout', LIKELY, { status });
    if (status === 429) return finding('rate-limited', 'server', LIKELY, { status });
    if (status === 403) return finding('access-denied', 'auth', POSSIBLE, { status });
    if (status === 401) {
      return isAuthenticationHandshake(row, status, context) ? null : finding('auth-required', 'auth', LIKELY, { status });
    }
    const target = getSignInTarget(row);
    if (!target) return null;
    const evidence = { status, host: target.host };
    if (isApiCall(row)) return finding('auth-redirect-api', 'auth', LIKELY, evidence);
    const count = countSignInRedirects(row, context);
    if (count >= LOOP_MIN_REDIRECTS) return finding('auth-redirect-loop', 'auth', LIKELY, { ...evidence, count });
    return finding('auth-redirect', 'auth', POSSIBLE, evidence);
  }

  function diagnoseDelay(row, status) {
    if (row.servedFrom || isLongLived(row)) return [];
    const findings = [];
    const add = (id, durationMs) => findings.push(finding(id, 'performance', LIKELY, { durationMs }));
    const dns = getPhase(row, 'dns');
    const connect = getPhase(row, 'connect');
    const wait = getPhase(row, 'wait');
    if (dns >= SLOW_DNS_MS) add('slow-dns', dns);
    if (connect >= SLOW_CONNECT_MS) add('slow-connect', connect);
    // An unknown duration is stored as 0, which any wait would exceed. Without
    // a status no answer arrived, so the wait does not show a slow one.
    if (status && !row._overviewUnknownDuration && wait >= SLOW_SERVER_MS && wait >= row.duration * WAIT_SHARE) add('slow-server', wait);
    return findings;
  }

  // One failure names one cause; the delays of a request that failed are part
  // of that failure. A request that succeeded may be slow in several phases.
  function diagnoseRequest(row, context = createDiagnosticContext([row])) {
    if (!row || typeof row !== 'object' || row._pendingRequest) return [];
    const status = getStatus(row);
    if (row.failureReason) {
      const failure = diagnoseErrorCode(row, getErrorCode(row), status, context);
      return failure ? [failure] : [];
    }
    const failure = diagnoseStatus(row, status, context);
    return failure ? [failure] : diagnoseDelay(row, status);
  }

  publish(Object.freeze({ DIAGNOSIS_IDS, createDiagnosticContext, diagnoseRequest }));
})((api) => {
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.NetworkPlusDiagnostics = api;
});
