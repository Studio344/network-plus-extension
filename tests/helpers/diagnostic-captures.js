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
  {
    name: 'wrong Basic password, then the right one',
    entries: [0, 3000].map((offset) => entry({ at: offset, status: 401, responseHeaders: { 'WWW-Authenticate': 'Basic realm="site"' } }))
      .concat(entry({ at: 6000 })),
    expected: [[], ['auth-required'], []],
    // The scheme is redacted, so the second challenge may be a Windows authentication step.
    expectedSanitized: [[], [], []],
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

module.exports = { ORIGIN, SIGN_IN, POSITIVE_CAPTURES, NEGATIVE_CAPTURES, at, entry, failed };
