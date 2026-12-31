'use strict';

/**
 * Synthetic captures for the diagnosis rules. Every host is a reserved example
 * name or a public sign-in host, and nothing here comes from a real session.
 * `expected` lists the exact finding IDs of each entry, so a rule that fires
 * where it should not fails the same test as one that stays silent.
 */

const START = Date.parse('2026-03-02T09:00:00.000Z');
const ORIGIN = 'https://app.example.test';

const at = (offsetMs) => new Date(START + offsetMs).toISOString();
const headers = (source = {}) => Object.entries(source).map(([name, value]) => ({ name, value }));

function entry(options = {}) {
  const status = options.status ?? 200;
  return {
    startedDateTime: at(options.at || 0),
    time: options.time ?? 80,
    ...(options.type ? { _resourceType: options.type } : {}),
    ...(options.initiator ? { _initiator: options.initiator } : {}),
    ...(options.fromCache ? { _fromCache: options.fromCache } : {}),
    request: {
      method: options.method || 'GET',
      url: options.url || ORIGIN + '/api/items',
      httpVersion: 'HTTP/2',
      headers: headers(options.requestHeaders),
      queryString: [],
      cookies: [],
      headersSize: -1,
      bodySize: 0,
      ...(options.postData ? { postData: { mimeType: 'application/x-www-form-urlencoded', text: options.postData } } : {}),
    },
    response: {
      status,
      statusText: options.statusText || '',
      httpVersion: 'HTTP/2',
      headers: headers(options.responseHeaders),
      cookies: [],
      content: { size: 0, mimeType: options.mimeType || 'application/json' },
      redirectURL: options.redirectURL || '',
      headersSize: -1,
      bodySize: 0,
      ...(options.error ? { _error: options.error } : {}),
    },
    cache: {},
    timings: { blocked: 1, dns: -1, connect: -1, ssl: -1, send: 1, wait: 70, receive: 8, ...options.timings },
  };
}

const failed = (error, options) => entry({ status: 0, error, timings: { wait: -1, receive: -1 }, ...options });
const one = (name, source, ...expected) => ({ name, entries: [source], expected: [expected] });

const API_URL = 'https://api.example.test/v1';
const SIGN_IN = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=sample';

const POSITIVE_CAPTURES = [
  one('unknown host', failed('net::ERR_NAME_NOT_RESOLVED'), 'dns-lookup'),
  one('DNS server timeout', failed('net::ERR_DNS_TIMED_OUT'), 'dns-lookup'),
  one('Fiddler DNS failure', entry({ status: 502, statusText: 'Fiddler - DNS Lookup Failed' }), 'dns-lookup'),
  one('expired certificate', failed('net::ERR_CERT_DATE_INVALID'), 'tls-certificate-date'),
  one('private certificate authority', failed('net::ERR_CERT_AUTHORITY_INVALID'), 'tls-certificate-authority'),
  one('certificate for another name', failed('net::ERR_CERT_COMMON_NAME_INVALID'), 'tls-certificate-name'),
  one('revoked certificate', failed('net::ERR_CERT_REVOKED'), 'tls-certificate'),
  one('missing client certificate', failed('net::ERR_SSL_CLIENT_AUTH_CERT_NEEDED'), 'tls-client-certificate'),
  one('no common TLS version', failed('net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH'), 'tls-handshake'),
  one('unreachable proxy', failed('net::ERR_PROXY_CONNECTION_FAILED'), 'proxy-connection'),
  one('PAC script failure', failed('net::ERR_PAC_SCRIPT_FAILED'), 'proxy-connection'),
  one('refused tunnel', failed('net::ERR_TUNNEL_CONNECTION_FAILED'), 'proxy-tunnel'),
  one('CONNECT answered with 403', entry({ method: 'CONNECT', url: 'api.example.test:443', status: 403 }), 'proxy-tunnel'),
  one('proxy authentication', entry({ status: 407, responseHeaders: { 'Proxy-Authenticate': 'Negotiate' } }), 'proxy-authentication'),
  one('error page of a proxy', entry({ status: 503, responseHeaders: { 'X-Squid-Error': 'ERR_CONNECT_FAIL 111' } }), 'proxy-response'),
  one('captive portal', entry({ status: 511 }), 'captive-portal'),
  one('ad blocker', failed('net::ERR_BLOCKED_BY_CLIENT'), 'blocked-by-client'),
  one('browser policy', failed('net::ERR_BLOCKED_BY_ADMINISTRATOR'), 'blocked-by-policy'),
  one('cross-origin resource policy', failed('net::ERR_BLOCKED_BY_RESPONSE'), 'blocked-by-response'),
  {
    ...one(
      'cross-origin resource policy with its reason',
      failed('net::ERR_BLOCKED_BY_RESPONSE.NotSameOriginAfterDefaultedToSameOriginByCoep'),
      'blocked-by-response',
    ),
    // Sanitized HAR keeps an error only when it is a bare code.
    expectedSanitized: [[]],
  },
  // Sanitizing removes the origins, so the mismatch can no longer be seen.
  {
    ...one(
      'CORS block that kept its status',
      failed('net::ERR_FAILED', { status: 200, type: 'fetch', url: API_URL, requestHeaders: { Origin: ORIGIN } }),
      'cors-blocked',
    ),
    expectedSanitized: [[]],
  },
  {
    ...one(
      'CORS block for another origin',
      failed('net::ERR_FAILED', {
        status: 200,
        url: API_URL,
        requestHeaders: { Origin: ORIGIN },
        responseHeaders: { 'Access-Control-Allow-Origin': 'https://other.example.test' },
      }),
      'cors-blocked',
    ),
    expectedSanitized: [[]],
  },
  {
    ...one(
      'CORS block for an origin written with a trailing slash',
      failed('net::ERR_FAILED', {
        status: 200,
        url: API_URL,
        requestHeaders: { Origin: ORIGIN },
        responseHeaders: { 'Access-Control-Allow-Origin': ORIGIN + '/' },
      }),
      'cors-blocked',
    ),
    expectedSanitized: [[]],
  },
  one(
    'server error that the browser reports as a CORS block',
    failed('net::ERR_FAILED', { status: 500, type: 'fetch', requestHeaders: { Origin: ORIGIN } }),
    'server-error',
  ),
  one('empty error page', failed('net::ERR_HTTP_RESPONSE_CODE_FAILURE', { status: 502, type: 'document' }), 'server-bad-gateway'),
  one(
    'preflight answered with 401',
    entry({ method: 'OPTIONS', status: 401, requestHeaders: { Origin: ORIGIN, 'Access-Control-Request-Method': 'PUT' } }),
    'cors-preflight',
  ),
  one(
    'preflight redirected to sign-in',
    entry({
      method: 'OPTIONS',
      status: 302,
      redirectURL: SIGN_IN,
      requestHeaders: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET' },
    }),
    'cors-preflight',
  ),
  one('closed port', failed('net::ERR_CONNECTION_REFUSED'), 'connection-refused'),
  one('reset connection', failed('net::ERR_CONNECTION_RESET'), 'connection-dropped'),
  one('empty response', failed('net::ERR_EMPTY_RESPONSE'), 'connection-dropped'),
  one('chunked body that never ended', failed('net::ERR_INCOMPLETE_CHUNKED_ENCODING', { status: 200 }), 'connection-dropped'),
  one('body shorter than its Content-Length', failed('net::ERR_CONTENT_LENGTH_MISMATCH', { status: 200 }), 'connection-dropped'),
  one('Fiddler receive failure', entry({ status: 504, statusText: 'Fiddler - Receive Failure' }), 'connection-dropped'),
  one('Fiddler send failure', entry({ status: 504, statusText: 'Fiddler - Send Failure' }), 'connection-dropped'),
  one('Fiddler upstream proxy failure', entry({ status: 502, statusText: 'Fiddler - Gateway Connection Failed' }), 'proxy-connection'),
  one('Fiddler connection failure',entry({ status: 502, statusText: 'Fiddler - Connection Failed' }), 'connection-failed'),
  one('no route', failed('net::ERR_ADDRESS_UNREACHABLE'), 'connection-failed'),
  one('offline', failed('net::ERR_INTERNET_DISCONNECTED'), 'offline'),
  one('network change', failed('net::ERR_NETWORK_CHANGED'), 'network-changed'),
  one('HTTP/2 error', failed('net::ERR_HTTP2_PROTOCOL_ERROR'), 'protocol-error'),
  one('connection timeout', failed('net::ERR_CONNECTION_TIMED_OUT', { time: 21000 }), 'timeout-connection'),
  one('general timeout', failed('net::ERR_TIMED_OUT', { time: 30000 }), 'timeout-connection'),
  one('gateway timeout', entry({ status: 504, time: 60000, timings: { wait: 59900 } }), 'timeout-gateway'),
  one('CDN origin timeout', entry({ status: 524 }), 'timeout-gateway'),
  one('request timeout', entry({ status: 408 }), 'timeout-request'),
  one(
    'client that gave up',
    failed('net::ERR_ABORTED', { type: 'xhr', time: 30000, timings: { wait: 29900 } }),
    'timeout-client',
  ),
  // DevTools counts the whole time as blocked when no response arrived.
  one(
    'client that gave up, all of it recorded as blocked',
    failed('net::ERR_ABORTED', { type: 'fetch', time: 30000, timings: { blocked: 30000, send: 0, wait: 0, receive: 0 } }),
    'timeout-client',
  ),
  one('application error',entry({ status: 500 }), 'server-error'),
  one('unlisted 5xx', entry({ status: 507 }), 'server-error'),
  one('bad gateway', entry({ status: 502 }), 'server-bad-gateway'),
  one('CDN cannot reach the origin', entry({ status: 521 }), 'server-bad-gateway'),
  one('overloaded service', entry({ status: 503, responseHeaders: { 'Retry-After': '120' } }), 'server-unavailable'),
  one('rate limit', entry({ status: 429, responseHeaders: { 'Retry-After': '30' } }), 'rate-limited'),
  one('missing sign-in', entry({ status: 401 }), 'auth-required'),
  one('missing permission', entry({ status: 403 }), 'access-denied'),
  one('browser redirect limit', failed('net::ERR_TOO_MANY_REDIRECTS'), 'redirect-loop'),
  one('expired session of an API call', entry({ status: 302, type: 'fetch', redirectURL: SIGN_IN }), 'auth-redirect-api'),
  one(
    'protocol-relative redirect to a sign-in host',
    entry({ status: 302, type: 'fetch', redirectURL: SIGN_IN.replace('https:', '') }),
    'auth-redirect-api',
  ),
  {
    name: 'rejected password followed by a successful one',
    entries: [entry({ at: 0, method: 'POST', status: 401 }), entry({ at: 8000, method: 'POST', status: 200 })],
    expected: [['auth-required'], []],
  },
  {
    name: 'expired token followed by a retry with a new one',
    entries: [entry({ at: 0, status: 401, responseHeaders: { 'WWW-Authenticate': 'Bearer' } }), entry({ at: 300 })],
    expected: [['auth-required'], []],
    // The scheme is redacted, so this may be a Windows authentication step.
    expectedSanitized: [[], []],
  },
  one(
    'API sign-in redirect known only from its headers',
    entry({ status: 302, requestHeaders: { 'Sec-Fetch-Dest': 'empty' }, responseHeaders: { Location: '/account/login?next=%2Fapi' } }),
    'auth-redirect-api',
  ),
  one('page that asks to sign in', entry({ status: 302, type: 'document', redirectURL: '/saml2/login' }), 'auth-redirect'),
  {
    name: 'page that bounces between the app and its sign-in host',
    entries: [0, 1500, 3000].flatMap((offset) => [
      entry({ at: offset, url: ORIGIN + '/home?try=' + offset, status: 302, type: 'document', redirectURL: SIGN_IN }),
      entry({ at: offset + 500, url: SIGN_IN, status: 302, type: 'document', redirectURL: ORIGIN + '/home' }),
    ]),
    expected: [0, 1, 2].flatMap(() => [['auth-redirect-loop'], []]),
  },
  one('slow name lookup', entry({ time: 1600, timings: { dns: 1500 } }), 'slow-dns'),
  one('slow connection', entry({ time: 4200, timings: { connect: 4000, ssl: 3000 } }), 'slow-connect'),
  one('slow server', entry({ time: 9000, timings: { wait: 8800 } }), 'slow-server'),
  one('slow lookup and slow server', entry({ time: 9000, timings: { dns: 1200, wait: 7000 } }), 'slow-dns', 'slow-server'),
];

const NEGATIVE_CAPTURES = [
  one('success', entry()),
  one('not modified', entry({ status: 304 })),
  one('not found', entry({ status: 404 })),
  one('unknown failure without a kept status', failed('net::ERR_FAILED')),
  one('request canceled by the page', failed('net::ERR_ABORTED', { time: 120 })),
  one('long abort with no timing evidence', failed('net::ERR_ABORTED', { type: 'xhr', time: 30000 })),
  one('status 0 with no reason', entry({ status: 0 })),
  one('free text that only looks like an error code', failed('page said ERR_NAME_NOT_RESOLVED')),
  one('unknown network error', failed('net::ERR_SOMETHING_NEW')),
  one('status text of a real server', entry({ status: 200, statusText: 'Fiddler - DNS Lookup Failed' })),
  one('plain redirect', entry({ status: 301, type: 'document', redirectURL: ORIGIN + '/new-home' })),
  one('redirect whose query mentions login', entry({ status: 302, type: 'fetch', redirectURL: ORIGIN + '/home?from=/login' })),
  one('path that only contains a sign-in word', entry({ status: 302, type: 'document', redirectURL: ORIGIN + '/authors/blogin' })),
  one('host that only resembles a sign-in host', entry({ status: 302, type: 'fetch', redirectURL: 'https://notokta.com/start' })),
  one('return from the sign-in host', entry({ url: SIGN_IN, status: 302, type: 'document', redirectURL: ORIGIN + '/signin-oidc' })),
  one('step inside the sign-in flow', entry({ url: ORIGIN + '/login', status: 302, type: 'document', redirectURL: SIGN_IN })),
  one('sign-out', entry({ url: ORIGIN + '/logout', status: 302, type: 'document', redirectURL: ORIGIN + '/login' })),
  one('sign-in page itself', entry({ url: ORIGIN + '/login', type: 'document' })),
  one('unreadable redirect target', entry({ status: 302, type: 'fetch', redirectURL: 'http://[bad' })),
  one('successful preflight', entry({ method: 'OPTIONS', status: 204, requestHeaders: { 'Access-Control-Request-Method': 'PUT' } })),
  one(
    'failure of a same-origin request',
    failed('net::ERR_FAILED', { status: 200, method: 'POST', requestHeaders: { Origin: ORIGIN } }),
  ),
  one(
    'download stopped after the server had answered',
    failed('net::ERR_ABORTED', { status: 200, type: 'document', time: 12000, timings: { wait: 11900 } }),
  ),
  one(
    'failure on an origin the server allows',
    failed('net::ERR_FAILED', {
      status: 200,
      url: API_URL,
      requestHeaders: { Origin: ORIGIN },
      responseHeaders: { 'Access-Control-Allow-Origin': ORIGIN },
    }),
  ),
  one(
    'failure whose origin header cannot be read',
    failed('net::ERR_FAILED', {
      status: 200,
      url: API_URL,
      requestHeaders: { Origin: '[REDACTED]' },
      responseHeaders: { 'Access-Control-Allow-Origin': ORIGIN },
    }),
  ),
  one(
    'failure on a server that allows every origin',
    failed('net::ERR_FAILED', {
      status: 200,
      url: API_URL,
      requestHeaders: { Origin: ORIGIN },
      responseHeaders: { 'Access-Control-Allow-Origin': '*' },
    }),
  ),
  one('squid header on a success', entry({ responseHeaders: { 'X-Squid-Error': 'none' } })),
  one('slow answer from the cache', entry({ fromCache: 'disk', time: 9000, timings: { wait: 8800 } })),
  one('event stream', entry({ type: 'eventsource', mimeType: 'text/event-stream', time: 90000, timings: { wait: 80000 } })),
  one('long poll', entry({ url: ORIGIN + '/signalr/poll?transport=longPolling', type: 'xhr', time: 30000, timings: { wait: 29900 } })),
  one('long download with a quick answer', entry({ time: 60000, timings: { wait: 300, receive: 59000 } })),
  one('wait that is a small part of a long request', entry({ time: 60000, timings: { wait: 6000, receive: 53000 } })),
  one('timings just below every limit', entry({ time: 8900, timings: { dns: 999, connect: 2999, wait: 4900 } })),
  {
    name: 'Windows authentication handshake',
    entries: [
      entry({ at: 0, status: 401, responseHeaders: { 'WWW-Authenticate': 'Negotiate' } }),
      entry({ at: 90, status: 401, responseHeaders: { 'WWW-Authenticate': 'Negotiate' } }),
      entry({ at: 200, status: 200 }),
    ],
    expected: [[], [], []],
  },
  {
    name: 'proxy sign-in that succeeds',
    entries: [
      entry({ at: 0, status: 407, responseHeaders: { 'Proxy-Authenticate': 'Negotiate' } }),
      entry({ at: 90, status: 407, responseHeaders: { 'Proxy-Authenticate': 'Negotiate' } }),
      entry({ at: 200, status: 200 }),
    ],
    expected: [[], [], []],
  },
  {
    name: 'proxy sign-in that succeeds for a tunnel',
    entries: [
      entry({ at: 0, method: 'CONNECT', url: 'api.example.test:443', status: 407, responseHeaders: { 'Proxy-Authenticate': 'NTLM' } }),
      entry({ at: 90, method: 'CONNECT', url: 'api.example.test:443', status: 200 }),
    ],
    expected: [[], []],
  },
  {
    name: 'preflight that the proxy first asked to sign in',
    entries: [0, 90].map((offset) => entry({
      at: offset,
      method: 'OPTIONS',
      status: offset ? 204 : 407,
      requestHeaders: { Origin: ORIGIN, 'Access-Control-Request-Method': 'PUT' },
      responseHeaders: offset ? {} : { 'Proxy-Authenticate': 'Negotiate' },
    })),
    expected: [[], []],
  },
  {
    name: 'answer of the same millisecond that came first is no sign-in that succeeded',
    entries: [entry({ at: 0, status: 200 }), entry({ at: 0, status: 407, responseHeaders: { 'Proxy-Authenticate': 'Basic realm="proxy"' } })],
    expected: [[], ['proxy-authentication']],
  },
  {
    name: 'Basic listed after another scheme',
    entries: [entry({ at: 0, status: 401, responseHeaders: { 'WWW-Authenticate': 'Bearer realm="api", Basic realm="site"' } }), entry({ at: 60 })],
    expected: [[], []],
  },
  {
    name: 'Basic sign-ins side by side and one after another',
    entries: [0, 3, 5000].map((offset) => entry({ at: offset, status: 401, responseHeaders: { 'WWW-Authenticate': 'Basic realm="site"' } }))
      .concat([60, 70, 5060].map((offset) => entry({ at: offset }))),
    expected: [[], [], [], [], [], []],
  },
  {
    name: 'Digest sign-in',
    entries: [entry({ at: 0, status: 401, responseHeaders: { 'WWW-Authenticate': 'Digest realm="site", nonce="sample"' } }), entry({ at: 60 })],
    expected: [[], []],
  },
  {
    name: 'Basic sign-in',
    entries: [entry({ at: 0, status: 401, responseHeaders: { 'WWW-Authenticate': 'Basic realm="site"' } }), entry({ at: 60 })],
    expected: [[], []],
  },
  one(
    'sign-out sent on to the identity provider',
    entry({ url: ORIGIN + '/api/session/end', status: 302, type: 'fetch', redirectURL: 'https://login.microsoftonline.com/common/oauth2/v2.0/logout' }),
  ),
  one('long wait of a request that got no answer', entry({ status: 0, time: 8000, timings: { wait: 7900 } })),
  {
    name: 'API polled three times after the session ended is no loop',
    entries: [0, 2000, 4000].map((offset) => entry({ at: offset, status: 302, type: 'fetch', redirectURL: SIGN_IN })),
    expected: [['auth-redirect-api'], ['auth-redirect-api'], ['auth-redirect-api']],
  },
  {
    name: 'three sign-ins spread over an hour are no loop',
    entries: [0, 1800000, 3600000].map((offset) => entry({ at: offset, status: 302, type: 'document', redirectURL: SIGN_IN })),
    expected: [['auth-redirect'], ['auth-redirect'], ['auth-redirect']],
  },
  {
    name: '401 that a much later success does not explain',
    entries: [entry({ at: 0, status: 401 }), entry({ at: 60000, status: 200 })],
    expected: [['auth-required'], []],
  },
];

const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const CALLBACK = ORIGIN + '/signin-oidc';
const IDP = 'https://login.microsoftonline.com';
const ALLOWED = { 'Access-Control-Allow-Origin': ORIGIN };
const preflightHeaders = (method) => ({ Origin: ORIGIN, 'Access-Control-Request-Method': method });
const bearer = (error) => ({ 'WWW-Authenticate': 'Bearer realm="api", error="' + error + '"' });

// The form an identity provider posts to the app, with the status it reports.
function samlPost(status, nested) {
  const code = (value, inner = '') => '<samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:' + value + '">' + inner + '</samlp:StatusCode>';
  const xml = '<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_sample" Version="2.0">' +
    '<samlp:Status>' + code(status, nested ? code(nested) : '') + '</samlp:Status></samlp:Response>';
  return 'SAMLResponse=' + encodeURIComponent(Buffer.from(xml).toString('base64')) + '&RelayState=sample';
}
const samlEntry = (status, more) => entry({ method: 'POST', url: ORIGIN + '/saml/acs', type: 'document', postData: samlPost(status), ...more });
const tokenRequest = (grant, more) => entry({ method: 'POST', url: TOKEN_URL, status: 400, type: 'fetch', postData: 'grant_type=' + encodeURIComponent(grant) + '&client_id=sample', ...more });
const corsFailure = (more) => failed('net::ERR_FAILED', { status: 200, type: 'fetch', url: API_URL, ...more });
// Sanitizing redacts query values, challenges, origins and request bodies, and
// keeps an error only when it is a net::ERR_* code.
const lost = (capture, ...left) => ({ ...capture, expectedSanitized: [left] });

// The rules of stage 3: sign-in flows, oversized requests, Firefox error
// codes, and two CORS blocks that the headers of a capture prove.
POSITIVE_CAPTURES.push(
  lost(one('sign-in refused by the identity provider',
    entry({ url: SIGN_IN, status: 302, type: 'document', redirectURL: CALLBACK + '?error=access_denied&error_description=sample&state=sample' }),
    'auth-flow-denied')),
  lost(one('authorization error in the fragment of the redirect',
    entry({ url: SIGN_IN, status: 302, type: 'document', responseHeaders: { Location: ORIGIN + '/#error=invalid_scope&state=sample' } }),
    'auth-flow-error')),
  {
    name: 'callback that arrives with the error of the sign-in page',
    entries: [
      entry({ at: 0, url: SIGN_IN, status: 302, type: 'document', redirectURL: CALLBACK + '?error=unauthorized_client&state=sample' }),
      entry({ at: 50, url: CALLBACK + '?error=unauthorized_client&state=sample', type: 'document' }),
    ],
    expected: [['auth-flow-error'], ['auth-flow-error']],
    expectedSanitized: [[], []],
  },
  {
    name: 'callback with an error that the app answers with 500',
    entries: [
      entry({ at: 0, url: SIGN_IN, status: 302, type: 'document', redirectURL: CALLBACK + '?state=sample&error=access_denied' }),
      entry({ at: 50, url: CALLBACK + '?state=sample&error=access_denied', status: 500, type: 'document' }),
    ],
    expected: [['auth-flow-denied'], ['auth-flow-denied']],
    // The error is redacted. The failure follows from it and is not its cause.
    expectedSanitized: [[], []],
  },
  lost(one('SAML response that reports a failure', samlEntry('Responder', { status: 302, redirectURL: ORIGIN + '/error' }), 'auth-saml-failed')),
  lost(one('SAML failure that the app answers with 403', samlEntry('Requester', { status: 403 }), 'auth-saml-failed'), 'access-denied'),
  lost(one('error that the identity provider posts to the app',
    entry({ method: 'POST', url: CALLBACK, status: 302, type: 'document', redirectURL: ORIGIN + '/error', postData: 'error=access_denied&error_description=sample&state=sample',
      requestHeaders: { Origin: IDP } }),
    'auth-flow-denied')),
  lost(one('refused token request', tokenRequest('refresh_token'), 'auth-token-refused')),
  lost(one('token request of a client that failed to authenticate',
    tokenRequest('client_credentials', { url: 'https://sample.auth0.com/oauth/token', status: 401 }), 'auth-token-refused'), 'auth-required'),
  lost(one('refused token exchange of another provider',
    tokenRequest('urn:ietf:params:oauth:grant-type:jwt-bearer', { url: 'https://oauth2.googleapis.com/token' }), 'auth-token-refused')),
  one('API call sent to an authorization request on an unknown host',
    entry({ status: 302, type: 'fetch', redirectURL: 'https://id.example.test/as/start?response_type=code&client_id=sample&redirect_uri=sample' }),
    'auth-redirect-api'),
  lost(one('claims challenge', entry({ status: 401, type: 'fetch', responseHeaders: bearer('insufficient_claims') }), 'auth-step-up'), 'auth-required'),
  lost(one('step-up challenge', entry({ status: 401, responseHeaders: bearer('insufficient_user_authentication') }), 'auth-step-up'), 'auth-required'),
  lost(one('token without the scope', entry({ status: 403, type: 'fetch', responseHeaders: bearer('insufficient_scope') }), 'auth-insufficient-scope'),
    'access-denied'),
  one('body too large', entry({ method: 'POST', status: 413 }), 'payload-too-large'),
  one('headers too large', entry({ status: 431, type: 'document' }), 'headers-too-large'),
  one('URL too long', entry({ status: 414 }), 'headers-too-large'),
  lost(one('unknown host in Firefox', failed('NS_ERROR_UNKNOWN_HOST'), 'dns-lookup')),
  lost(one('reset connection in Firefox', failed('NS_ERROR_NET_RESET'), 'connection-dropped')),
  lost(one('refused connection in Firefox', failed('NS_ERROR_CONNECTION_REFUSED'), 'connection-refused')),
  lost(one('timeout in Firefox', failed('NS_ERROR_NET_TIMEOUT'), 'timeout-connection')),
  lost(one('unreachable proxy in Firefox', failed('NS_ERROR_PROXY_CONNECTION_REFUSED'), 'proxy-connection')),
  lost(one('offline in Firefox', failed('NS_ERROR_OFFLINE'), 'offline')),
  lost(one('redirect limit of Firefox', failed('NS_ERROR_REDIRECT_LOOP'), 'redirect-loop')),
  lost(one('wildcard answer to a request with cookies',
    corsFailure({ requestHeaders: { Origin: ORIGIN, Cookie: 'sid=sample' }, responseHeaders: { 'Access-Control-Allow-Origin': '*' } }), 'cors-blocked')),
  lost(one('request with cookies that the answer allows no credentials for',
    corsFailure({ requestHeaders: { Origin: ORIGIN, Cookie: 'sid=sample' }, responseHeaders: ALLOWED }), 'cors-blocked')),
  {
    name: 'request whose preflight was refused',
    entries: [
      failed('net::ERR_FAILED', { at: 0, method: 'PUT', type: 'fetch', url: API_URL, requestHeaders: { Origin: ORIGIN } }),
      entry({ at: 5, method: 'OPTIONS', url: API_URL, status: 403, requestHeaders: preflightHeaders('PUT') }),
    ],
    expected: [['cors-preflight'], ['cors-preflight']],
  },
  {
    name: 'sign-in loop that comes back by a posted form',
    entries: [0, 1500, 3000].flatMap((offset) => [
      entry({ at: offset, url: ORIGIN + '/home', status: 302, redirectURL: SIGN_IN }),
      entry({ at: offset + 500, method: 'POST', url: CALLBACK, status: 302, redirectURL: ORIGIN + '/home', requestHeaders: { Origin: IDP } }),
    ]),
    expected: [0, 1, 2].flatMap(() => [['auth-redirect-loop'], []]),
    // The origin of the form is redacted, so the way back is not seen.
    expectedSanitized: [0, 1, 2].flatMap(() => [['auth-redirect'], []]),
  },
);

NEGATIVE_CAPTURES.push(
  one('silent check that finds no session',
    entry({ url: SIGN_IN + '&prompt=none', status: 302, type: 'document', redirectURL: CALLBACK + '?error=login_required&state=sample' })),
  one('callback of a silent check', entry({ url: CALLBACK + '?error=interaction_required&state=sample', type: 'document' })),
  one('callback with a code', entry({ url: CALLBACK + '?code=sample&state=sample', status: 302, type: 'document', redirectURL: ORIGIN + '/home' })),
  one('page whose own query is named error', entry({ url: ORIGIN + '/search?error=access_denied', type: 'document' })),
  one('error word that no authorization server sends', entry({ url: ORIGIN + '/report?error=not_found&state=open', type: 'document' })),
  one('callback with an error that no sign-in page sent', entry({ url: CALLBACK + '?error=unauthorized_client&state=sample', type: 'document' })),
  one('callback with an error and a code', entry({ url: SIGN_IN, status: 302, type: 'document', redirectURL: CALLBACK + '?error=access_denied&state=sample&code=sample' })),
  one('page whose own query carries an error and a state', entry({ url: ORIGIN + '/jobs?error=server_error&state=open', type: 'document' })),
  one('password reset that Azure AD B2C reports as a denial',
    entry({ url: SIGN_IN, status: 302, type: 'document', redirectURL: CALLBACK + '?error=access_denied&error_description=AADB2C90118%3A+sample&state=sample' })),
  one('form of the app itself with an error and a description',
    entry({ method: 'POST', url: ORIGIN + '/feedback', type: 'document', postData: 'error=access_denied&error_description=sample', requestHeaders: { Origin: ORIGIN } })),
  one('error form whose sender is not known',
    entry({ method: 'POST', url: CALLBACK, type: 'document', postData: 'error=access_denied&error_description=sample&state=sample' })),
  one('SAML logout that reports a failure',
    entry({ method: 'POST', url: ORIGIN + '/saml/slo', type: 'document', postData: samlPost('Responder').replace('SAMLResponse=', 'SAMLResponse=' + encodeURIComponent(Buffer.from('<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Responder"/></samlp:Status></samlp:LogoutResponse>').toString('base64')) + '&ignored=') })),
  one('SAML response with a comment before its status',
    entry({ method: 'POST', url: ORIGIN + '/saml/acs', type: 'document', postData: 'SAMLResponse=' + encodeURIComponent(Buffer.from('<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"><!-- <samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Responder"/> --><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status></samlp:Response>').toString('base64')) })),
  one('device sign-in that polls with the short grant name', tokenRequest('device_code')),
  one('SAML response that reports success', samlEntry('Success', { status: 302, redirectURL: ORIGIN + '/home' })),
  one('SAML response that cannot be read',
    entry({ method: 'POST', url: ORIGIN + '/saml/acs', type: 'document', postData: 'SAMLResponse=%25%25not-base64&RelayState=sample' })),
  one('form field that only mentions SAMLResponse', entry({ method: 'POST', postData: 'note=SAMLResponse%3D' })),
  one('granted token request', tokenRequest('authorization_code', { status: 200 })),
  one('device sign-in that polls before the user confirmed', tokenRequest('urn:ietf:params:oauth:grant-type:device_code')),
  one('refused token request whose grant cannot be read', entry({ method: 'POST', url: TOKEN_URL, status: 400, type: 'fetch' })),
  one('passive SAML check that finds no session',
    entry({ method: 'POST', url: ORIGIN + '/saml/acs', status: 302, type: 'document', redirectURL: ORIGIN + '/', postData: samlPost('Responder', 'NoPassive') })),
  one('form with an error field that no authorization server sends', entry({ method: 'POST', postData: 'error=access_denied&name=sample' })),
  one('rejected form of an API that is no token endpoint', entry({ method: 'POST', url: ORIGIN + '/api/v1/token', status: 400 })),
  one('page under a token path', entry({ url: TOKEN_URL, status: 400, type: 'document' })),
  one('expired token asks for no step up', entry({ status: 401, type: 'fetch', responseHeaders: bearer('invalid_token') }), 'auth-required'),
  one('scope error of another scheme',
    entry({ status: 403, responseHeaders: { 'WWW-Authenticate': 'Custom error="insufficient_scope"' } }), 'access-denied'),
  one('held answer that the client asked for',
    entry({ type: 'fetch', url: ORIGIN + '/api/changes', time: 30000, timings: { wait: 29900 }, requestHeaders: { Prefer: 'respond-async, wait=30' } })),
  {
    name: 'calls without a resource type that never come back from the sign-in page are no loop',
    entries: [0, 2000, 4000].map((offset) => entry({ at: offset, status: 302, redirectURL: SIGN_IN })),
    expected: [['auth-redirect'], ['auth-redirect'], ['auth-redirect']],
  },
  {
    name: 'redirects to a sign-in page of the app itself beside another redirect are no loop',
    entries: [0, 2000, 4000].flatMap((offset) => [
      entry({ at: offset, status: 302, redirectURL: ORIGIN + '/login?returnUrl=sample' }),
      entry({ at: offset + 500, url: ORIGIN + '/auth/session', status: 302, redirectURL: ORIGIN + '/home' }),
    ]),
    expected: [0, 1, 2].flatMap(() => [['auth-redirect'], []]),
  },
  one('aborted load in Firefox', failed('NS_BINDING_ABORTED')),
  one('unknown Firefox error', failed('NS_ERROR_FAILURE')),
  one('navigation with cookies that failed on a wildcard answer',
    corsFailure({ type: 'document', requestHeaders: { Origin: ORIGIN, Cookie: 'sid=sample', 'Sec-Fetch-Mode': 'navigate' }, responseHeaders: { 'Access-Control-Allow-Origin': '*' } })),
  one('no-cors request with cookies that the answer allows no credentials for',
    corsFailure({ requestHeaders: { Origin: ORIGIN, Cookie: 'sid=sample', 'Sec-Fetch-Mode': 'no-cors' }, responseHeaders: ALLOWED })),
  {
    name: 'failure after a preflight that the proxy stopped',
    entries: [
      entry({ at: 0, method: 'OPTIONS', url: API_URL, status: 407, requestHeaders: preflightHeaders('PUT') }),
      failed('net::ERR_FAILED', { at: 5, method: 'PUT', url: API_URL, requestHeaders: { Origin: ORIGIN } }),
    ],
    expected: [['proxy-authentication'], []],
  },
  one('failure on a wildcard answer to a request with a token alone',
    corsFailure({ requestHeaders: { Origin: ORIGIN, Authorization: 'Bearer sample' }, responseHeaders: { 'Access-Control-Allow-Origin': '*' } })),
  one('failure of a request with cookies that the answer allows credentials for',
    corsFailure({ requestHeaders: { Origin: ORIGIN, Cookie: 'sid=sample' }, responseHeaders: { ...ALLOWED, 'Access-Control-Allow-Credentials': 'true' } })),
  {
    name: 'failure after a preflight that was accepted',
    entries: [
      entry({ at: 0, method: 'OPTIONS', url: API_URL, status: 204, requestHeaders: preflightHeaders('PUT') }),
      failed('net::ERR_FAILED', { at: 5, method: 'PUT', url: API_URL, requestHeaders: { Origin: ORIGIN } }),
    ],
    expected: [[], []],
  },
  {
    name: 'failure beside a refused preflight for another method',
    entries: [
      entry({ at: 0, method: 'OPTIONS', url: API_URL, status: 403, requestHeaders: preflightHeaders('DELETE') }),
      failed('net::ERR_FAILED', { at: 5, method: 'PUT', url: API_URL, requestHeaders: { Origin: ORIGIN } }),
    ],
    expected: [['cors-preflight'], []],
  },
  {
    name: 'failure long after a refused preflight',
    entries: [
      entry({ at: 0, method: 'OPTIONS', url: API_URL, status: 403, requestHeaders: preflightHeaders('PUT') }),
      failed('net::ERR_FAILED', { at: 60000, method: 'PUT', url: API_URL, requestHeaders: { Origin: ORIGIN } }),
    ],
    expected: [['cors-preflight'], []],
  },
);

// The rules of stage 4: a session probe, an answer that is held on purpose, and
// a failed sign-in callback that is captured without the redirect before it.
const probe = (more) => entry({ url: ORIGIN + '/api/me', status: 401, type: 'fetch', ...more });
const waited = (ms, more) => entry({ type: 'fetch', time: ms + 60, timings: { wait: ms }, ...more });

POSITIVE_CAPTURES.push(
  lost(one('failed callback captured without the redirect before it',
    entry({ url: ORIGIN + '/login/oauth2/code/sample?error=unauthorized_client&state=sample', status: 500, type: 'document' }), 'auth-flow-error')),
  one('session probe that sent a token', probe({ requestHeaders: { Authorization: 'Bearer sample' } }), 'auth-required'),
  one('session probe answered with a challenge', probe({ responseHeaders: { 'WWW-Authenticate': 'Bearer' } }), 'auth-required'),
  one('identity address opened as a page', probe({ type: 'document' }), 'auth-required'),
  one('change of the own account without a session', probe({ method: 'POST' }), 'auth-required'),
  {
    name: 'session that ended between two probes',
    entries: [probe({ at: 0, status: 200 }), probe({ at: 1800000 })],
    expected: [[], ['auth-required']],
  },
  {
    name: 'session that ended long after an accepted sign-in',
    entries: [entry({ at: 0, method: 'POST', url: ORIGIN + '/login', type: 'fetch' }), probe({ at: 1800000 })],
    expected: [[], ['auth-required']],
  },
  one('session probe that sent an API key', probe({ requestHeaders: { 'X-Api-Key': 'sample' } }), 'auth-required'),
  one('identity address opened as a page, known from its headers', probe({ type: undefined, requestHeaders: { 'Sec-Fetch-Dest': 'document' } }), 'auth-required'),
  // Once redacted, the value may be a long wait, so it counts as one.
  lost(one('answer slower than a wait in milliseconds', waited(40000, { url: ORIGIN + '/api/report?wait=2000' }), 'slow-server')),
  {
    name: 'slow work sent one after the other',
    entries: [0, 25100, 50200].map((offset) => waited(25000, { at: offset, method: 'POST', url: ORIGIN + '/graphql' })),
    expected: [['slow-server'], ['slow-server'], ['slow-server']],
  },
  {
    name: 'probe beside a page that is sent to sign in',
    entries: [probe({ at: 0 }), entry({ at: 500, url: ORIGIN + '/home', status: 302, type: 'document', redirectURL: SIGN_IN })],
    expected: [['auth-required'], ['auth-redirect']],
  },
  {
    name: 'probe that finds no session after an accepted sign-in',
    entries: [entry({ at: 0, method: 'POST', url: ORIGIN + '/login', type: 'fetch' }), probe({ at: 300 })],
    expected: [[], ['auth-required']],
  },
  one('waiting address that answered too soon to be held', waited(8000, { url: ORIGIN + '/api/messages/next' }), 'slow-server'),
  one('list of the same news', waited(25000, { url: ORIGIN + '/api/notifications' }), 'slow-server'),
  one('query that ends before its time limit', waited(12000, { url: ORIGIN + '/api/report?timeout=30' }), 'slow-server'),
  one('answer slower than the wait the client asked for', waited(9000, { url: ORIGIN + '/api/report?wait=2' }), 'slow-server'),
  {
    name: 'slow calls in a row that take different times',
    entries: [[0, 25000], [25100, 31000], [56200, 22000]].map(([offset, ms]) => waited(ms, { at: offset })),
    expected: [['slow-server'], ['slow-server'], ['slow-server']],
  },
  {
    name: 'slow calls of the same length with a pause between them',
    entries: [0, 60000, 120000].map((offset) => waited(25000, { at: offset })),
    expected: [['slow-server'], ['slow-server'], ['slow-server']],
  },
  {
    name: 'two slow calls in a row are no chain',
    entries: [0, 25100].map((offset) => waited(25000, { at: offset })),
    expected: [['slow-server'], ['slow-server']],
  },
);

NEGATIVE_CAPTURES.push(
  one('session probe of a visitor', probe()),
  one('session probe that reads only the headers', probe({ method: 'HEAD' })),
  {
    name: 'session probe after a sign-out',
    entries: [probe({ at: 0, status: 200 }), entry({ at: 5000, method: 'POST', url: ORIGIN + '/logout', type: 'fetch' }), probe({ at: 6000 })],
    expected: [[], [], []],
  },
  {
    name: 'session probe before the user signs in',
    entries: [probe({ at: 0 }), entry({ at: 9000, method: 'POST', url: ORIGIN + '/login', type: 'fetch' })],
    expected: [[], []],
  },
  one('answer held at an address that says so', waited(55000, { url: ORIGIN + '/api/notifications/next' })),
  one('answer held as long as the client asked', waited(41000, { url: ORIGIN + '/v1/kv/sample?index=3&wait=60s' })),
  one('answer held up to the limit in milliseconds', waited(30000, { url: ORIGIN + '/sync?timeout=30000' })),
  {
    name: 'requests that a page keeps open one at a time',
    entries: [0, 25100, 50200].map((offset) => waited(25000, { at: offset })),
    expected: [[], [], []],
  },
  one('failing payment callback with an error parameter',
    entry({ url: ORIGIN + '/payment/callback?error=access_denied&state=sample', status: 500, type: 'document' }), 'server-error'),
  one('gateway failure on a callback without the redirect before it',
    entry({ url: ORIGIN + '/auth/callback?error=server_error&state=sample', status: 502, type: 'document' }), 'server-bad-gateway'),
);

module.exports = { ORIGIN, SIGN_IN, POSITIVE_CAPTURES, NEGATIVE_CAPTURES, at, entry, failed, samlPost };
