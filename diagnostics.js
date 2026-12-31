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
    // Firefox names its failures another way. A HAR that Playwright records
    // with Firefox holds these codes.
    ['dns-lookup', 'dns', /^NS_ERROR_UNKNOWN_HOST$/],
    ['proxy-connection', 'proxy', /^NS_ERROR_(?:UNKNOWN_PROXY_HOST|PROXY_CONNECTION_REFUSED)$/],
    ['timeout-connection', 'timeout', /^NS_ERROR_NET_TIMEOUT$/],
    ['connection-refused', 'connection', /^NS_ERROR_CONNECTION_REFUSED$/],
    ['connection-dropped', 'connection', /^NS_ERROR_NET_(?:RESET|INTERRUPT|PARTIAL_TRANSFER)$/],
    ['offline', 'connection', /^NS_ERROR_OFFLINE$/],
    ['redirect-loop', 'redirect', /^NS_ERROR_REDIRECT_LOOP$/],
  ];

  const DIAGNOSIS_IDS = Object.freeze([
    ...new Set(ERROR_CODE_RULES.map(([id]) => id)),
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
    'payload-too-large',
    'headers-too-large',
    'auth-flow-denied',
    'auth-flow-error',
    'auth-saml-failed',
    'auth-token-refused',
    'auth-step-up',
    'auth-insufficient-scope',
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
  // RFC 6749 section 5.2: a token endpoint answers a refused request with 400,
  // or with 401 when the client itself failed to authenticate.
  const TOKEN_PATH_PATTERN = /\/(?:oauth2?|connect|openid-connect)\/(?:[\w.-]+\/){0,3}token$/i;
  const TOKEN_HOSTS = new Set(['oauth2.googleapis.com']);
  // The errors an authorization server may send back to the app (RFC 6749
  // section 4.1.2.1, OpenID Connect Core section 3.1.2.6). The four that answer
  // a silent check (login_required, interaction_required, consent_required,
  // account_selection_required) are left out: an app that asks without a
  // prompt expects them and signs in the usual way next.
  const DENIED_FLOW_ERROR = 'access_denied';
  const FLOW_ERRORS = new Set([
    DENIED_FLOW_ERROR, 'invalid_request', 'unauthorized_client', 'unsupported_response_type', 'invalid_scope',
    'server_error', 'temporarily_unavailable', 'invalid_request_uri', 'invalid_request_object',
    'request_not_supported', 'request_uri_not_supported', 'registration_not_supported',
  ]);
  // RFC 6750 section 3.1, and the challenges that ask for a step up: RFC 9470
  // and the claims challenge of Microsoft Entra.
  const BEARER_PATTERN = /(?:^|,\s*)bearer\b/i;
  const SCOPE_ERROR_PATTERN = /\berror\s*=\s*"?insufficient_scope\b/i;
  const STEP_UP_ERROR_PATTERN = /\berror\s*=\s*"?(?:insufficient_claims|insufficient_user_authentication)\b/i;
  // SAML 2.0 core section 3.2.2.2: the first status code of a response is
  // Success, or says which side failed.
  const SAML_STATUS_PREFIX = 'urn:oasis:names:tc:SAML:2.0:status:';
  const SAML_RESPONSE_PATTERN = /^\s*(?:<\?xml[^>]*\?>\s*)?<(?:[\w.-]+:)?Response[\s>]/;
  const SAML_STATUS_PATTERN = /<(?:[\w.-]+:)?StatusCode\b[^<>]*?\bValue\s*=\s*["']urn:oasis:names:tc:SAML:2\.0:status:([A-Za-z]+)["']/;
  const FORM_BODY_MAX_CHARS = 512 * 1024;
  // The status follows the issuer and the signature, which holds a certificate.
  const SAML_HEAD_MAX_CHARS = 64 * 1024;
  // One request for a token. A device or a back-channel sign-in polls instead.
  const SINGLE_GRANT_PATTERN = /^(?:authorization_code|refresh_token|client_credentials|password|urn:ietf:params:oauth:grant-type:(?:jwt-bearer|token-exchange|saml2-bearer))$/;
  // Azure AD B2C sends this code when the user follows the link to reset a
  // password, and the app then starts that flow.
  const EXPECTED_DENIAL_PATTERN = /^AADB2C90118\b/;
  const LONG_POLL_PATTERN = /long-?poll|\/(?:poll|polling|comet|signalr|subscribe|events)(?:[/.?]|$)/i;
  // A feed of news and a word for waiting: the server holds such an answer until
  // there is something to tell. A list of the same news is no such address, and
  // an answer that came sooner than a server usually holds one was slow.
  const HELD_ANSWER_PATTERN = /\/(?:notifications?|messages?|updates?|changes|jobs?|tasks?|queues?)\/(?:next|wait|listen|watch)\/?$|\/(?:_changes|getupdates)\/?$/i;
  const HELD_ANSWER_MS = 20 * 1000;
  // A duration that the client wrote into the query, such as wait=60s,
  // timeout=30 or timeout=30000.
  const DURATION_PATTERN = /^(\d{1,7})(ms|s|m)?$/;
  const DURATION_UNITS_MS = { ms: 1, s: 1000, m: 60 * 1000 };
  // Without a unit a number from here on is read as milliseconds.
  const BARE_MILLISECONDS_FROM = 1000;
  // Requests in a row that a page keeps open one at a time, and how much their
  // times and the gaps between them may differ.
  const POLL_CHAIN_LENGTH = 3;
  const POLL_CHAIN_GAP_MS = 1000;
  const POLL_CHAIN_SPREAD = 0.02;
  // An address that answers who is signed in.
  const IDENTITY_PATH_PATTERN = /\/(?:me|user|whoami|userinfo|current[-_]?user|session)\/?$|\/(?:users?|accounts?|sessions?|auth)\/(?:current|self|status)\/?$/i;
  const CREDENTIAL_HEADERS = ['authorization', 'x-auth-token', 'x-access-token', 'x-api-key'];
  // Where frameworks and sign-in proxies take the answer of an identity
  // provider. A callback of another kind, such as a payment, is none.
  const SIGN_IN_CALLBACK_PATTERN = /\/signin-[\w-]+\/?$|\/(?:auth|oauth2?|oidc|sso|login|signin|authorization-code)\/(?:[\w.-]+\/){0,2}(?:callback|code|idpresponse)(?:\/[\w.-]+)?\/?$|^\/callback\/?$/i;
  // How an app itself answers a sign-in result it cannot use. A status of a
  // gateway has a cause of its own.
  const CALLBACK_FAILURE_STATUSES = new Set([400, 401, 403, 500]);
  const REDACTED_VALUE = '[REDACTED]';
  // Schemes a browser answers by itself after a 401 or 407 asked for them. A
  // redacted challenge may be one, so it counts.
  const HANDSHAKE_SCHEME_PATTERN = /(?:^|,\s*)(?:basic|digest)\b|\b(?:negotiate|ntlm|redacted)\b/i;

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
    const text = typeof row.failureReason === 'string' ? row.failureReason : '';
    const match = /^(?:net::)?(ERR_[A-Z0-9_]{1,64})(?:\.[A-Za-z]{1,80})?$/.exec(text) || /^(NS_ERROR_[A-Z0-9_]{1,64})$/.exec(text);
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
      LONG_POLL_PATTERN.test(String(row.url || '')) ||
      // RFC 7240 section 4.3: the client asks the server to hold the answer.
      // A redacted preference may be that one, so it counts.
      /(?:^|[,;]\s*)wait\s*=\s*\d|\bredacted\b/i.test(getHeader(row.requestHeaders, 'prefer'));
  }

  // Whether the client asked for an answer that is held this long. "wait" says
  // so by itself. "timeout" may also limit a slow query, so it counts only when
  // the answer came at that limit: a query that runs out of time fails instead.
  function asksForHeldAnswer(url, wait) {
    return ['wait', 'timeout'].some((name) => {
      const value = url.searchParams.get(name) || '';
      if (value === REDACTED_VALUE) return wait >= HELD_ANSWER_MS;
      const [, amount, unit] = DURATION_PATTERN.exec(value) || [];
      if (!amount) return false;
      const limit = Number(amount) * DURATION_UNITS_MS[unit || (Number(amount) < BARE_MILLISECONDS_FROM ? 's' : 'ms')];
      return wait <= limit * 1.1 && (name === 'wait' || wait >= limit * 0.9);
    });
  }

  // Whether the request is one of several that follow each other without a
  // pause and all take almost the same time. The times of a slow server vary;
  // one that holds its answers up to a limit keeps to it. Only GET counts, as
  // a page also sends slow work one after the other.
  function isInPollChain(row, context) {
    if (row.method !== 'GET') return false;
    const alike = context.getEndpointRows(row).filter((other) =>
      getStatus(other) === getStatus(row) && Math.abs(other.duration - row.duration) <= row.duration * POLL_CHAIN_SPREAD);
    const follows = (from, to) => {
      const gap = getDelay(from, to) - from.duration;
      return gap >= 0 && gap <= POLL_CHAIN_GAP_MS;
    };
    const count = (isNext) => {
      let found = 0;
      for (let current = row; current && found < POLL_CHAIN_LENGTH; found += 1) {
        const from = current;
        current = alike.find((other) => isNext(from, other));
      }
      return found;
    };
    // Both counts hold the request itself.
    const length = count(follows) + count((from, other) => follows(other, from)) - 1;
    return length >= POLL_CHAIN_LENGTH;
  }

  // Whether a server held a finished answer until it had news.
  function isHeldAnswer(row, wait, context) {
    const url = parseUrl(row.url);
    if (!url) return false;
    if (asksForHeldAnswer(url, wait)) return true;
    return wait >= HELD_ANSWER_MS && (HELD_ANSWER_PATTERN.test(url.pathname) || isInPollChain(row, context));
  }

  function isSignInUrl(url) {
    const host = url.hostname.toLowerCase();
    return SIGN_IN_HOSTS.has(host) || SIGN_IN_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
      SIGN_IN_PATH_PATTERN.test(url.pathname) ||
      // RFC 6749 section 4.1.1: these two make an authorization request,
      // whatever the host and the path are called.
      (url.searchParams.has('response_type') && url.searchParams.has('client_id'));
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

  // The error an authorization server wrote into a query, a fragment or a form.
  // A sanitized capture still shows that there was one, but not which.
  function readFlowError(text) {
    const params = new URLSearchParams(text.replace(/^[?#]/, ''));
    const error = params.get('error') || '';
    if ((!FLOW_ERRORS.has(error) && error !== REDACTED_VALUE) || params.has('code') || EXPECTED_DENIAL_PATTERN.test(params.get('error_description') || '')) return '';
    return params.has('state') || params.has('error_description') ? error : '';
  }

  function getRedirectTarget(row, source) {
    return REDIRECT_STATUSES.has(getStatus(row)) ? parseUrl(row.redirectURL || getHeader(row.responseHeaders, 'location'), source) : null;
  }

  // The page on another origin that sent a form here, when it is a sign-in page.
  function getSignInSender(row, source) {
    const sender = row.method === 'POST' ? parseUrl(getHeader(row.requestHeaders, 'origin') || getHeader(row.requestHeaders, 'referer')) : null;
    return sender && sender.origin !== source.origin && isSignInUrl(sender) ? sender : null;
  }

  // The form a POST sent, or '' for another body and for one too long to read.
  function getPostedForm(row) {
    const text = row.method === 'POST' && row.requestPostData ? row.requestPostData.text : '';
    return typeof text === 'string' && text.length <= FORM_BODY_MAX_CHARS && /^[^\s<{[]*=/.test(text) ? text : '';
  }

  // The error a sign-in page wrote into the address it redirects to.
  function getReturnedFlowError(row, source) {
    const target = isSignInUrl(source) ? getRedirectTarget(row, source) : null;
    return target ? { error: readFlowError(target.search) || readFlowError(target.hash), target } : { error: '', target: null };
  }

  // The error an authorization server sends back to the app in place of a
  // code or a token, and the host that reported it. An app may use the same
  // words in its own addresses and forms, so the error counts only where it
  // comes from a sign-in page: in the redirect that leaves that page, in the
  // request such a redirect led to, and in the form that such a page posted
  // (the form_post response mode). A capture may start after that redirect. The
  // error then counts at an address made for sign-in results, when the app
  // could not use what it got.
  function getFlowError(row, context) {
    const source = parseUrl(row.url);
    if (!source) return null;
    const returned = getReturnedFlowError(row, source).error;
    if (returned) return { error: returned, host: source.host };
    const arrived = readFlowError(source.search);
    if (arrived) {
      if (SIGN_IN_CALLBACK_PATTERN.test(source.pathname) && CALLBACK_FAILURE_STATUSES.has(getStatus(row))) return { error: arrived, host: source.host };
      const sent = context.getRows().some((other) => {
        const from = other && other !== row ? parseUrl(other.url) : null;
        const { error, target } = from ? getReturnedFlowError(other, from) : { error: '' };
        return error === arrived && target.origin === source.origin && target.pathname === source.pathname;
      });
      return sent ? { error: arrived, host: source.host } : null;
    }
    const posted = getSignInSender(row, source) ? readFlowError(getPostedForm(row)) : '';
    return posted ? { error: posted, host: source.host } : null;
  }

  function isTokenRequest(row, url) {
    if (row.method !== 'POST' || !url) return false;
    const host = url.hostname.toLowerCase();
    return TOKEN_PATH_PATTERN.test(url.pathname) ||
      (/\/token$/i.test(url.pathname) && (TOKEN_HOSTS.has(host) || SIGN_IN_HOSTS.has(host)));
  }

  function isAcceptedSignIn(row) {
    const url = row.method === 'POST' && getStatus(row) >= 200 && getStatus(row) < 400 ? parseUrl(row.url) : null;
    return Boolean(url) && !SIGN_OUT_PATH_PATTERN.test(url.pathname) && (isSignInUrl(url) || isTokenRequest(row, url));
  }

  // Whether a refused token request asked for a token once. A device or a
  // back-channel sign-in polls the endpoint, which answers 400 until the user
  // has confirmed (RFC 8628 section 3.5), so a poll and a request whose grant
  // cannot be read are left unnamed.
  function isSingleTokenRequest(row) {
    return SINGLE_GRANT_PATTERN.test(new URLSearchParams(getPostedForm(row)).get('grant_type') || '');
  }

  // Whether a form post hands the app a SAML response that reports a failure.
  // The status stands outside the assertion, so encryption does not hide it.
  // NoPassive answers a request that asked not to show a sign-in page, as an
  // app does to check for a session. The answer to a sign-out is no sign-in
  // result, and a comment could hold a status that is none.
  function carriesFailedSamlResponse(row) {
    const text = getPostedForm(row);
    if (!text.includes('SAMLResponse=')) return false;
    try {
      const xml = atob((new URLSearchParams(text).get('SAMLResponse') || '').replace(/\s+/g, '')).slice(0, SAML_HEAD_MAX_CHARS);
      if (!SAML_RESPONSE_PATTERN.test(xml) || xml.includes('<!--') || xml.includes('<![CDATA[')) return false;
      const status = SAML_STATUS_PATTERN.exec(xml);
      return Boolean(status) && status[1] !== 'Success' && !xml.includes(SAML_STATUS_PREFIX + 'NoPassive');
    } catch (_error) {
      return false;
    }
  }

  // A tunnel request names a host and a port, not a URL.
  function getEndpointKey(row, method = row.method) {
    const url = parseUrl(row.url);
    if (url) return String(method || '') + ' ' + url.origin + url.pathname;
    return method === 'CONNECT' && typeof row.url === 'string' && row.url ? 'CONNECT ' + row.url.toLowerCase() : '';
  }

  // Rules that compare requests read this index. It is built on first use, so
  // a diagnosis that needs one row alone costs nothing extra.
  function createDiagnosticContext(rows) {
    let index = null;
    let signIns = null;
    let signOuts = null;
    return {
      getEndpointRows(row, method) {
        if (!index) {
          index = new Map();
          for (const candidate of Array.isArray(rows) ? rows : []) {
            const key = candidate ? getEndpointKey(candidate) : '';
            if (!key || !Number.isFinite(candidate.clientStartEpoch)) continue;
            if (!index.has(key)) index.set(key, []);
            index.get(key).push(candidate);
          }
        }
        return index.get(getEndpointKey(row, method)) || [];
      },
      getRows() {
        return Array.isArray(rows) ? rows : [];
      },
      // Redirects to a sign-in page, and sign-ins that were sent and accepted.
      getSignIns() {
        if (!signIns) signIns = this.getRows().filter((row) => row && (getSignInTarget(row) || isAcceptedSignIn(row)));
        return signIns;
      },
      getSignOuts() {
        if (!signOuts) signOuts = this.getRows().filter((row) => {
          const url = row ? parseUrl(row.url) : null;
          return Boolean(url) && SIGN_OUT_PATH_PATTERN.test(url.pathname);
        });
        return signOuts;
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
  function isSoonAfter(from, to, windowMs = HANDSHAKE_WINDOW_MS) {
    const delay = getDelay(from, to);
    return Number.isNaN(delay) || delay === 0 ? to.id > from.id : delay > 0 && delay <= windowMs;
  }

  // Windows authentication answers 401 once or twice before it succeeds, and
  // Basic and Digest once: the client learns from the challenge what to send.
  // A proxy asks the same way with 407, and has let the request through once
  // any other answer follows. A missing or other challenge is no handshake.
  // A wrong password that the next try corrects looks the same and stays
  // unnamed: requests that run side by side each get a challenge of their own.
  function isAuthenticationHandshake(row, status, context) {
    const proxy = status === 407;
    const challenges = getHeaders(row.responseHeaders, proxy ? 'proxy-authenticate' : 'www-authenticate');
    if (!challenges.some((value) => HANDSHAKE_SCHEME_PATTERN.test(value))) return false;
    return context.getEndpointRows(row).some((other) => {
      const answer = getStatus(other);
      return other !== row && (proxy ? answer && answer !== 407 : answer >= 200 && answer < 400) && isSoonAfter(row, other);
    });
  }

  // A page asks who is signed in, and 401 is how many servers say "nobody". It
  // is a failure only when something shows that a user was expected: a
  // challenge, a credential that was sent (a cookie is none, since visitors
  // have cookies too), a redirect to a sign-in page at that time, or a session
  // that began before and that no sign-out ended. A session may last for hours,
  // so its age does not matter.
  function isSessionProbe(row, context) {
    const url = parseUrl(row.url);
    if (!url || !['GET', 'HEAD'].includes(row.method) || !IDENTITY_PATH_PATTERN.test(url.pathname)) return false;
    if (row.resourceType === 'document' || getHeader(row.requestHeaders, 'sec-fetch-dest') === 'document') return false;
    if (getHeaders(row.responseHeaders, 'www-authenticate').length || CREDENTIAL_HEADERS.some((name) => getHeader(row.requestHeaders, name))) return false;
    const isBefore = (from, to) => isSoonAfter(from, to, Infinity);
    const hadSession = (other) => isBefore(other, row) &&
      !context.getSignOuts().some((signOut) => isBefore(other, signOut) && isBefore(signOut, row));
    return !context.getEndpointRows(row).some((other) => getStatus(other) >= 200 && getStatus(other) < 300 && hadSession(other)) &&
      !context.getSignIns().some((other) => (getSignInTarget(other) ? !(Math.abs(getDelay(other, row)) > LOOP_WINDOW_MS) : hadSession(other)));
  }

  // Browsers fail a request whose preflight was refused, and record no status
  // for it. DevTools may list either of the two first. A 407 comes from a
  // proxy that asks to sign in, and where one preflight for the method was
  // accepted in that time the failure may have another reason.
  function getRefusedPreflight(row, context) {
    const method = String(row.method || '').toUpperCase();
    const preflights = context.getEndpointRows(row, 'OPTIONS').filter((other) =>
      other !== row && isPreflight(other) && !(Math.abs(getDelay(other, row)) > HANDSHAKE_WINDOW_MS) &&
      getHeader(other.requestHeaders, 'access-control-request-method').toUpperCase() === method);
    const isRefused = (answer) => answer !== 407 && (answer >= 400 || REDIRECT_STATUSES.has(answer));
    if (preflights.some((other) => !isRefused(getStatus(other)))) return null;
    return preflights[0] || null;
  }

  function countSignInRedirects(row, context) {
    return context.getEndpointRows(row).filter((other) =>
      Math.abs(getDelay(row, other)) <= LOOP_WINDOW_MS && !isApiCall(other) && getSignInTarget(other),
    ).length;
  }

  // A page that loops comes back from the sign-in page each time: by a
  // redirect to the app, or by a form that the sign-in page posts to it. A
  // script that keeps calling after the session ended never comes back, and a
  // capture without resource types cannot tell the two apart otherwise.
  // The way back starts where the row was sent: on that origin, and on that
  // very page when the app signs in on its own origin. It ends on a page of
  // the app that is no sign-in or sign-out page itself.
  function returnsFromSignIn(row, signIn, context) {
    const app = parseUrl(row.url);
    return context.getRows().some((other) => {
      const source = other && other !== row && Math.abs(getDelay(row, other)) <= LOOP_WINDOW_MS ? parseUrl(other.url) : null;
      if (!source) return false;
      if (source.origin === signIn.origin && (source.origin !== app.origin || source.pathname === signIn.pathname)) {
        const target = getRedirectTarget(other, source);
        return Boolean(target) && target.origin === app.origin && !isSignInUrl(target) && !SIGN_OUT_PATH_PATTERN.test(target.pathname);
      }
      const sender = source.origin === app.origin ? getSignInSender(other, source) : null;
      return Boolean(sender) && sender.origin === signIn.origin;
    });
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
      // A form, a beacon and a no-cors request send Origin and cookies too,
      // and no CORS check reads their answer.
      const mode = getHeader(row.requestHeaders, 'sec-fetch-mode').toLowerCase();
      if (origin && origin !== readOrigin(row.url) && (!mode || mode === 'cors')) {
        if (!allowed || (readOrigin(allowed) && allowed !== sent)) {
          return finding('cors-blocked', 'cors', LIKELY, { ...evidence, header: 'Access-Control-Allow-Origin' });
        }
        // A cross-origin request carries cookies only when the page asked for
        // credentials, and such a request accepts neither "*" nor an answer
        // without Access-Control-Allow-Credentials: true.
        if (getHeader(row.requestHeaders, 'cookie')) {
          if (allowed === '*') return finding('cors-blocked', 'cors', LIKELY, { ...evidence, header: 'Access-Control-Allow-Origin' });
          if (allowed === sent && getHeader(row.responseHeaders, 'access-control-allow-credentials') !== 'true') {
            return finding('cors-blocked', 'cors', LIKELY, { ...evidence, header: 'Access-Control-Allow-Credentials' });
          }
        }
      }
    }
    if (code === 'ERR_FAILED' && !status) {
      const refused = getRefusedPreflight(row, context);
      if (refused) return finding('cors-preflight', 'cors', LIKELY, { code, status: getStatus(refused) });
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
    // What the identity provider told the app comes before the answer of the
    // app, which is a consequence of it.
    const flow = getFlowError(row, context);
    if (flow && flow.error === REDACTED_VALUE) {
      // The provider sent an error that can no longer be read, so the failure
      // that follows it is not the cause, and the cause cannot be named.
      if (CALLBACK_FAILURE_STATUSES.has(status)) return null;
    } else if (flow) {
      return finding(flow.error === DENIED_FLOW_ERROR ? 'auth-flow-denied' : 'auth-flow-error', 'auth', LIKELY, { status, host: flow.host });
    }
    const url = parseUrl(row.url);
    if (url && carriesFailedSamlResponse(row)) return finding('auth-saml-failed', 'auth', LIKELY, { status, host: url.host });
    if ((status === 400 || status === 401) && isTokenRequest(row, url) && isSingleTokenRequest(row)) {
      return finding('auth-token-refused', 'auth', LIKELY, { status, host: url.host });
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
    if (status === 413) return finding('payload-too-large', 'request', LIKELY, { status });
    if (status === 414 || status === 431) return finding('headers-too-large', 'request', LIKELY, { status });
    const bearer = status === 401 || status === 403
      ? getHeaders(row.responseHeaders, 'www-authenticate').filter((value) => BEARER_PATTERN.test(value)) : [];
    if (status === 403 && bearer.some((value) => SCOPE_ERROR_PATTERN.test(value))) {
      return finding('auth-insufficient-scope', 'auth', LIKELY, { status, header: 'WWW-Authenticate' });
    }
    if (status === 401 && bearer.some((value) => STEP_UP_ERROR_PATTERN.test(value))) {
      return finding('auth-step-up', 'auth', LIKELY, { status, header: 'WWW-Authenticate' });
    }
    if (status === 403) return finding('access-denied', 'auth', POSSIBLE, { status });
    if (status === 401) {
      return isAuthenticationHandshake(row, status, context) || isSessionProbe(row, context) ? null : finding('auth-required', 'auth', LIKELY, { status });
    }
    const target = getSignInTarget(row);
    if (!target) return null;
    const evidence = { status, host: target.host };
    if (isApiCall(row)) return finding('auth-redirect-api', 'auth', LIKELY, evidence);
    const count = countSignInRedirects(row, context);
    if (count >= LOOP_MIN_REDIRECTS && returnsFromSignIn(row, target, context)) return finding('auth-redirect-loop', 'auth', LIKELY, { ...evidence, count });
    return finding('auth-redirect', 'auth', POSSIBLE, evidence);
  }

  function diagnoseDelay(row, status, context) {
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
    if (status && !row._overviewUnknownDuration && wait >= SLOW_SERVER_MS && wait >= row.duration * WAIT_SHARE && !isHeldAnswer(row, wait, context)) add('slow-server', wait);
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
    return failure ? [failure] : diagnoseDelay(row, status, context);
  }

  publish(Object.freeze({ DIAGNOSIS_IDS, createDiagnosticContext, diagnoseRequest }));
})((api) => {
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.NetworkPlusDiagnostics = api;
});
