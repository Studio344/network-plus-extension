'use strict';

/**
 * Labelled validation set for the diagnosis rules, and the judge that scores
 * them. Every request is synthetic: hosts are reserved example names or public
 * sign-in hosts, and nothing here comes from a real session.
 *
 * A label is what a person who knows the whole story would name as the cause,
 * taken from how the protocol behaves and not from what the rules answer:
 *   - a finding ID: the request has this cause, and a rule exists for it;
 *   - 'other:<what>': the request has a cause that no rule can name, so the
 *     right answer is silence and silence still counts as a miss;
 *   - null: nothing is wrong with the request.
 * A request that failed always has a cause, known or not, so it is never null
 * unless the page or the user ended it on purpose. `also` lists a second cause
 * that is as true as the first, for a request that is slow in two phases.
 * Requests without a `cause` key only set the scene and are not scored.
 */

const START = Date.parse('2026-03-02T09:00:00.000Z');
const APP = 'https://app.example.test';
const API = 'https://api.example.test';
const SIGN_IN = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=sample';
const SIGN_OUT = 'https://login.microsoftonline.com/common/oauth2/v2.0/logout?post_logout_redirect_uri=sample';

const STATUS_TEXT = {
  101: 'Switching Protocols', 200: 'OK', 201: 'Created', 204: 'No Content', 206: 'Partial Content',
  301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  407: 'Proxy Authentication Required', 408: 'Request Timeout', 409: 'Conflict', 410: 'Gone',
  422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error', 501: 'Not Implemented',
  502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 507: 'Insufficient Storage',
  511: 'Network Authentication Required',
};
// What a Chromium browser sends for each kind of request over HTTPS.
const FETCH_DEST = {
  fetch: 'empty', xhr: 'empty', preflight: 'empty', eventsource: 'empty', document: 'document',
  script: 'script', image: 'image', media: 'video', websocket: 'websocket',
};

const problem = (rule, name, ...requests) => ({ rule, kind: 'problem', name, requests });
const normal = (rule, name, ...requests) => ({ rule, kind: 'normal', name, requests });
const confusing = (rule, name, ...requests) => ({ rule, kind: 'confusing', name, requests });
// A request that failed in the browser: no status, and the error code alone.
const failed = (error, cause, more) => ({ error, status: 0, cause, timings: { wait: -1, receive: -1 }, ...more });
const codeCase = (rule, name, error, more) => problem(rule, name, failed(error, rule, more));

const corsRequest = { url: API + '/v1/items', type: 'fetch', requestHeaders: { Origin: APP } };
const preflight = (status, more) => ({
  method: 'OPTIONS', url: API + '/v1/items', type: 'preflight', status,
  requestHeaders: { Origin: APP, 'Access-Control-Request-Method': 'PUT' }, ...more,
});
const challenge = (status, scheme, more) => ({
  status, responseHeaders: { [status === 407 ? 'Proxy-Authenticate' : 'WWW-Authenticate']: scheme }, ...more,
});

const CASES = [
  // --- Error codes of the browser. A SAZ carries no such code, so HAR only. ---
  codeCase('dns-lookup', 'unknown host', 'net::ERR_NAME_NOT_RESOLVED'),
  codeCase('dns-lookup', 'resolver gave no answer', 'net::ERR_NAME_RESOLUTION_FAILED'),
  codeCase('dns-lookup', 'DNS server timeout', 'net::ERR_DNS_TIMED_OUT'),
  codeCase('dns-lookup', 'DNS server failure', 'net::ERR_DNS_SERVER_FAILED'),
  codeCase('proxy-connection', 'unreachable proxy', 'net::ERR_PROXY_CONNECTION_FAILED'),
  codeCase('proxy-connection', 'no usable proxy in the list', 'net::ERR_NO_SUPPORTED_PROXIES'),
  codeCase('proxy-connection', 'PAC script failure', 'net::ERR_PAC_SCRIPT_FAILED'),
  codeCase('proxy-connection', 'SOCKS proxy failure', 'net::ERR_SOCKS_CONNECTION_FAILED'),
  codeCase('proxy-connection', 'mandatory proxy setting failed', 'net::ERR_MANDATORY_PROXY_CONFIGURATION_FAILED'),
  codeCase('proxy-tunnel', 'proxy refused the tunnel', 'net::ERR_TUNNEL_CONNECTION_FAILED'),
  codeCase('proxy-authentication', 'proxy sign-in scheme not supported', 'net::ERR_PROXY_AUTH_UNSUPPORTED'),
  codeCase('proxy-authentication', 'unexpected proxy sign-in', 'net::ERR_UNEXPECTED_PROXY_AUTH'),
  codeCase('tls-certificate-date', 'expired certificate', 'net::ERR_CERT_DATE_INVALID'),
  codeCase('tls-certificate-authority', 'private certificate authority', 'net::ERR_CERT_AUTHORITY_INVALID'),
  codeCase('tls-certificate-name', 'certificate for another name', 'net::ERR_CERT_COMMON_NAME_INVALID'),
  codeCase('tls-certificate', 'revoked certificate', 'net::ERR_CERT_REVOKED'),
  codeCase('tls-certificate', 'weak signature', 'net::ERR_CERT_WEAK_SIGNATURE_ALGORITHM'),
  codeCase('tls-certificate', 'certificate transparency', 'net::ERR_CERTIFICATE_TRANSPARENCY_REQUIRED'),
  codeCase('tls-client-certificate', 'missing client certificate', 'net::ERR_SSL_CLIENT_AUTH_CERT_NEEDED'),
  codeCase('tls-client-certificate', 'rejected client certificate', 'net::ERR_BAD_SSL_CLIENT_AUTH_CERT'),
  codeCase('tls-handshake', 'no common TLS version', 'net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH'),
  codeCase('tls-handshake', 'TLS protocol error', 'net::ERR_SSL_PROTOCOL_ERROR'),
  codeCase('blocked-by-client', 'ad blocker', 'net::ERR_BLOCKED_BY_CLIENT', { type: 'script', url: 'https://ads.example.test/tag.js' }),
  codeCase('blocked-by-client', 'blocked analytics beacon', 'net::ERR_BLOCKED_BY_CLIENT', { method: 'POST', type: 'ping', url: 'https://stats.example.test/collect' }),
  codeCase('blocked-by-policy', 'browser policy', 'net::ERR_BLOCKED_BY_ADMINISTRATOR'),
  codeCase('blocked-by-response', 'cross-origin resource policy', 'net::ERR_BLOCKED_BY_RESPONSE', { status: 200, type: 'image' }),
  codeCase('blocked-by-response', 'cross-origin resource policy with its reason', 'net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin', { status: 200, type: 'image' }),
  codeCase('blocked-by-response', 'opaque response blocking', 'net::ERR_BLOCKED_BY_ORB', { type: 'script' }),
  codeCase('timeout-connection', 'connection timeout', 'net::ERR_CONNECTION_TIMED_OUT', { time: 21000 }),
  codeCase('timeout-connection', 'general timeout', 'net::ERR_TIMED_OUT', { time: 30000 }),
  codeCase('connection-refused', 'closed port', 'net::ERR_CONNECTION_REFUSED'),
  codeCase('connection-dropped', 'reset connection', 'net::ERR_CONNECTION_RESET'),
  codeCase('connection-dropped', 'closed connection', 'net::ERR_CONNECTION_CLOSED'),
  codeCase('connection-dropped', 'empty response', 'net::ERR_EMPTY_RESPONSE'),
  codeCase('connection-dropped', 'reset in the middle of the body', 'net::ERR_CONNECTION_RESET', { status: 200 }),
  codeCase('connection-dropped', 'chunked body that never ended', 'net::ERR_INCOMPLETE_CHUNKED_ENCODING', { status: 200 }),
  codeCase('connection-dropped', 'body shorter than its Content-Length', 'net::ERR_CONTENT_LENGTH_MISMATCH', { status: 200 }),
  codeCase('connection-failed', 'no route', 'net::ERR_ADDRESS_UNREACHABLE'),
  codeCase('connection-failed', 'connection failed', 'net::ERR_CONNECTION_FAILED'),
  codeCase('offline', 'offline', 'net::ERR_INTERNET_DISCONNECTED'),
  codeCase('network-changed', 'network change', 'net::ERR_NETWORK_CHANGED'),
  codeCase('protocol-error', 'HTTP/2 error', 'net::ERR_HTTP2_PROTOCOL_ERROR', { status: 200 }),
  codeCase('protocol-error', 'HTTP/3 error', 'net::ERR_QUIC_PROTOCOL_ERROR'),
  codeCase('redirect-loop', 'browser redirect limit', 'net::ERR_TOO_MANY_REDIRECTS', { type: 'document' }),
  // Failures with a cause that no rule names.
  problem('error-code', 'blocked by the content security policy of the page', failed('net::ERR_BLOCKED_BY_CSP', 'other:csp')),
  problem('error-code', 'response that could not be decoded', failed('net::ERR_CONTENT_DECODING_FAILED', 'other:decoding', { status: 200 })),
  problem('error-code', 'response that is not HTTP', failed('net::ERR_INVALID_HTTP_RESPONSE', 'other:invalid-response')),
  problem('error-code', 'unsafe port', failed('net::ERR_UNSAFE_PORT', 'other:unsafe-port')),
  problem('error-code', 'error text of another browser', failed('NS_ERROR_UNKNOWN_HOST', 'dns-lookup')),
  confusing('error-code', 'navigation canceled by the next one', failed('net::ERR_ABORTED', null, { type: 'document', time: 120 })),
  confusing('error-code', 'download handed to the download manager', failed('net::ERR_ABORTED', null, { status: 200, type: 'document', time: 300 })),
  confusing('error-code', 'video range request that the player dropped', failed('net::ERR_ABORTED', null, { type: 'media', time: 15000, timings: { wait: 14900 } })),
  confusing('error-code', 'failure with no code and no status', failed('net::ERR_FAILED', 'other:unknown')),
  confusing('error-code', 'free text in place of an error code', failed('Request failed: see ERR_NAME_NOT_RESOLVED', 'other:unknown')),
  confusing('error-code', 'missing page that the browser reports as a failure', failed('net::ERR_HTTP_RESPONSE_CODE_FAILURE', null, { status: 404, type: 'document' })),
  problem('server-error', 'server error that the browser reports as a failure', failed('net::ERR_FAILED', 'server-error', { ...corsRequest, status: 500 })),
  problem('server-bad-gateway', 'empty error page of a gateway', failed('net::ERR_HTTP_RESPONSE_CODE_FAILURE', 'server-bad-gateway', { status: 502, type: 'document' })),

  // --- CORS. The block is known from the error code, so HAR only. ---
  problem('cors-blocked', 'response without Access-Control-Allow-Origin', failed('net::ERR_FAILED', 'cors-blocked', { ...corsRequest, status: 200 })),
  problem('cors-blocked', 'response that allows another origin',
    failed('net::ERR_FAILED', 'cors-blocked', { ...corsRequest, status: 200, responseHeaders: { 'Access-Control-Allow-Origin': 'https://other.example.test' } })),
  problem('cors-blocked', 'allowed origin written with a trailing slash',
    failed('net::ERR_FAILED', 'cors-blocked', { ...corsRequest, status: 200, responseHeaders: { 'Access-Control-Allow-Origin': APP + '/' } })),
  problem('cors-blocked', 'request from a sandboxed frame',
    failed('net::ERR_FAILED', 'cors-blocked', { ...corsRequest, status: 200, requestHeaders: { Origin: 'null' } })),
  problem('cors-blocked', 'wildcard answer to a request with cookies',
    failed('net::ERR_FAILED', 'cors-blocked', {
      ...corsRequest, status: 200, requestHeaders: { Origin: APP, Cookie: 'sid=sample' }, responseHeaders: { 'Access-Control-Allow-Origin': '*' },
    })),
  problem('cors-preflight', 'preflight answered with 401', preflight(401, { cause: 'cors-preflight' })),
  problem('cors-preflight', 'preflight answered with 404', preflight(404, { cause: 'cors-preflight' })),
  problem('cors-preflight', 'preflight answered with 405', preflight(405, { cause: 'cors-preflight' })),
  problem('cors-preflight', 'preflight answered with 500', preflight(500, { cause: 'cors-preflight' })),
  problem('cors-preflight', 'preflight redirected to sign-in', preflight(302, { cause: 'cors-preflight', location: SIGN_IN })),
  problem('cors-preflight', 'request whose preflight failed',
    preflight(403, { at: 0 }), failed('net::ERR_FAILED', 'cors-preflight', { ...corsRequest, method: 'PUT', at: 40 })),
  normal('cors-preflight', 'accepted preflight', preflight(204, { cause: null })),
  normal('cors-blocked', 'cross-origin call that the server allows',
    { ...corsRequest, cause: null, responseHeaders: { 'Access-Control-Allow-Origin': APP } }),
  confusing('cors-blocked', 'failed same-origin POST',
    failed('net::ERR_FAILED', 'other:unknown', { method: 'POST', url: APP + '/api/items', type: 'fetch', status: 200, requestHeaders: { Origin: APP } })),
  confusing('cors-blocked', 'failure on an origin the server allows',
    failed('net::ERR_FAILED', 'other:unknown', { ...corsRequest, status: 200, responseHeaders: { 'Access-Control-Allow-Origin': APP } })),
  confusing('cors-blocked', 'failure on a server that allows every origin',
    failed('net::ERR_FAILED', 'other:unknown', { ...corsRequest, status: 200, responseHeaders: { 'Access-Control-Allow-Origin': '*' } })),
  confusing('cors-preflight', 'OPTIONS probe that is no preflight', { method: 'OPTIONS', url: API + '/dav/', status: 405, cause: null }),

  // --- Proxies and other intermediaries. ---
  problem('proxy-authentication', 'proxy that rejects the sign-in', challenge(407, 'Basic realm="proxy"', { cause: 'proxy-authentication' })),
  problem('proxy-authentication', 'proxy sign-in that never succeeds',
    challenge(407, 'Negotiate', { at: 0, cause: 'proxy-authentication' }), challenge(407, 'Negotiate', { at: 90, cause: 'proxy-authentication' })),
  problem('proxy-tunnel', 'proxy forbids the tunnel', { method: 'CONNECT', url: 'api.example.test:443', status: 403, cause: 'proxy-tunnel' }),
  problem('proxy-tunnel', 'proxy cannot reach the host of the tunnel', { method: 'CONNECT', url: 'api.example.test:443', status: 502, cause: 'proxy-tunnel' }),
  problem('proxy-response', 'error page of a caching proxy',
    { status: 503, responseHeaders: { 'X-Squid-Error': 'ERR_CONNECT_FAIL 111', Server: 'squid/5.7' }, cause: 'proxy-response' }),
  problem('proxy-response', 'block page of a filtering proxy', { status: 403, responseHeaders: { Server: 'Zscaler/6.2' }, cause: 'proxy-response' }),
  problem('captive-portal', 'guest network asks for a sign-in', { status: 511, type: 'document', cause: 'captive-portal' }),
  problem('dns-lookup', 'Fiddler could not resolve the host', { status: 502, statusText: 'Fiddler - DNS Lookup Failed', cause: 'dns-lookup' }),
  problem('connection-failed', 'Fiddler could not connect', { status: 502, statusText: 'Fiddler - Connection Failed', cause: 'connection-failed' }),
  problem('connection-dropped', 'Fiddler lost the response', { status: 504, statusText: 'Fiddler - Receive Failure', cause: 'connection-dropped' }),
  problem('connection-dropped', 'Fiddler could not send the request', { status: 504, statusText: 'Fiddler - Send Failure', cause: 'connection-dropped' }),
  problem('proxy-connection', 'Fiddler could not reach the upstream proxy', { status: 502, statusText: 'Fiddler - Gateway Connection Failed', cause: 'proxy-connection' }),
  normal('proxy-tunnel', 'tunnel that opened', { method: 'CONNECT', url: 'api.example.test:443', status: 200, statusText: 'Connection Established', cause: null }),
  confusing('proxy-authentication', 'proxy sign-in that succeeds on the same request',
    challenge(407, 'Negotiate', { at: 0, cause: null }), challenge(407, 'Negotiate', { at: 60, cause: null }), { at: 140 }),
  confusing('proxy-authentication', 'NTLM proxy sign-in that succeeds',
    challenge(407, 'NTLM', { at: 0, cause: null }), { at: 80 }),
  confusing('proxy-authentication', 'proxy sign-in that succeeds for a tunnel',
    challenge(407, 'Negotiate', { method: 'CONNECT', url: 'api.example.test:443', at: 0, cause: null }),
    { method: 'CONNECT', url: 'api.example.test:443', status: 200, statusText: 'Connection Established', at: 70 }),
  confusing('proxy-authentication', 'Basic proxy sign-in that succeeds',
    challenge(407, 'Basic realm="proxy"', { at: 0, cause: null }), { at: 3000 }),
  confusing('proxy-authentication', 'preflight that the proxy first asked to sign in',
    preflight(407, { at: 0, cause: null, responseHeaders: { 'Proxy-Authenticate': 'Negotiate' } }), preflight(204, { at: 90, cause: null })),
  // The proxy let the request through, and the answer after it has the cause.
  problem('server-bad-gateway', 'bad gateway behind a proxy sign-in',
    challenge(407, 'Negotiate', { at: 0, cause: null }), { status: 502, at: 90, cause: 'server-bad-gateway' }),
  confusing('proxy-response', 'success served through a caching proxy',
    { responseHeaders: { Via: '1.1 proxy.example.test (squid/5.7)', 'X-Cache': 'HIT from proxy.example.test' }, cause: null }),
  confusing('proxy-response', 'missing page served through a caching proxy',
    { status: 404, responseHeaders: { Via: '1.1 proxy.example.test (squid/5.7)', 'X-Cache': 'MISS from proxy.example.test' }, cause: null }),
  confusing('dns-lookup', 'status text of a real server that mentions Fiddler', { status: 200, statusText: 'Fiddler - DNS Lookup Failed', cause: null }),

  // --- Statuses of the server. ---
  problem('server-error', 'application error', { status: 500, cause: 'server-error' }),
  problem('server-error', 'method the server does not implement', { status: 501, cause: 'server-error' }),
  problem('server-error', 'storage full', { status: 507, cause: 'server-error' }),
  problem('server-bad-gateway', 'bad gateway', { status: 502, cause: 'server-bad-gateway' }),
  problem('server-bad-gateway', 'CDN cannot reach the origin', { status: 521, cause: 'server-bad-gateway' }),
  problem('server-bad-gateway', 'CDN got an unknown error from the origin', { status: 520, cause: 'server-bad-gateway' }),
  problem('server-unavailable', 'overloaded service', { status: 503, responseHeaders: { 'Retry-After': '120' }, cause: 'server-unavailable' }),
  problem('server-unavailable', 'service in maintenance', { status: 503, type: 'document', cause: 'server-unavailable' }),
  problem('rate-limited', 'rate limit', { status: 429, responseHeaders: { 'Retry-After': '30' }, cause: 'rate-limited' }),
  problem('timeout-gateway', 'gateway timeout', { status: 504, time: 60000, timings: { wait: 59900 }, cause: 'timeout-gateway' }),
  problem('timeout-gateway', 'CDN origin timeout', { status: 524, time: 100000, timings: { wait: 99900 }, cause: 'timeout-gateway' }),
  problem('timeout-gateway', 'CDN cannot connect to the origin in time', { status: 522, cause: 'timeout-gateway' }),
  problem('timeout-request', 'request timeout', { status: 408, cause: 'timeout-request' }),
  problem('auth-required', 'API call without a token', { status: 401, type: 'fetch', responseHeaders: { 'WWW-Authenticate': 'Bearer' }, cause: 'auth-required' }),
  problem('auth-required', 'API call with an expired token, retried after a refresh',
    { status: 401, type: 'fetch', at: 0, responseHeaders: { 'WWW-Authenticate': 'Bearer error="invalid_token"' }, cause: 'auth-required' },
    { type: 'fetch', at: 400, cause: null }),
  problem('auth-required', 'unauthorized with no challenge', { status: 401, cause: 'auth-required' }),
  problem('auth-required', 'Windows sign-in that never succeeds',
    challenge(401, 'Negotiate', { at: 0, cause: 'auth-required' }), challenge(401, 'Negotiate', { at: 90, cause: 'auth-required' })),
  problem('auth-required', 'rejected password',
    challenge(401, 'Basic realm="site"', { at: 0, cause: 'auth-required' }), challenge(401, 'Basic realm="site"', { at: 6000, cause: 'auth-required' })),
  // The first 401 asks for the password; the second one rejects a wrong one.
  problem('auth-required', 'wrong Basic password, then the right one',
    challenge(401, 'Basic realm="site"', { at: 0, cause: null }), challenge(401, 'Basic realm="site"', { at: 3000, cause: 'auth-required' }), { at: 6000 }),
  problem('access-denied', 'missing permission', { status: 403, cause: 'access-denied' }),
  problem('access-denied', 'request refused by a web application firewall', { method: 'POST', status: 403, responseHeaders: { Server: 'cloudflare' }, cause: 'access-denied' }),
  confusing('rate-limited', 'success that carries rate-limit headers', { responseHeaders: { 'Retry-After': '0', 'X-RateLimit-Remaining': '1' }, cause: null }),
  // A HAR of another tool: no resource type and no error code.
  problem('auth-redirect-api', 'expired session of a script call in a HAR without resource types',
    { status: 302, location: SIGN_IN, requestHeaders: { 'X-Requested-With': 'XMLHttpRequest' }, cause: 'auth-redirect-api' }),
  problem('error-code', 'failed request in a HAR without error codes', { status: 0, cause: 'other:unknown', only: 'har' }),
  normal('status', 'success', { cause: null }),
  normal('status', 'created', { method: 'POST', status: 201, cause: null }),
  normal('status', 'no content', { method: 'DELETE', status: 204, cause: null }),
  normal('status', 'not modified', { status: 304, cause: null }),
  normal('status', 'moved for good', { status: 301, type: 'document', location: APP + '/new-home', cause: null }),
  confusing('status', 'missing page', { status: 404, cause: null }),
  confusing('status', 'missing icon', { status: 404, type: 'image', url: APP + '/favicon.ico', cause: null }),
  confusing('status', 'rejected form input', { method: 'POST', status: 400, cause: null }),
  confusing('status', 'edit conflict', { method: 'PUT', status: 409, cause: null }),
  confusing('status', 'validation error', { method: 'POST', status: 422, cause: null }),
  confusing('status', 'removed resource', { status: 410, cause: null }),
  confusing('auth-required', 'Windows sign-in with two challenges',
    challenge(401, 'Negotiate', { at: 0, cause: null }), challenge(401, 'Negotiate', { at: 90, cause: null }), { at: 200 }),
  confusing('auth-required', 'NTLM sign-in on a POST',
    challenge(401, 'NTLM', { method: 'POST', at: 0, cause: null }), challenge(401, 'NTLM', { method: 'POST', at: 50, cause: null }), { method: 'POST', at: 120 }),
  // RFC 7616: a Digest client cannot answer before the 401 gave it a nonce.
  confusing('auth-required', 'Digest sign-in',
    challenge(401, 'Digest realm="site", nonce="sample", qop="auth"', { at: 0, cause: null }), { at: 60 }),
  // RFC 7617: the browser sends a Basic password only after the 401 asked for it.
  confusing('auth-required', 'Basic sign-in with a saved password',
    challenge(401, 'Basic realm="site"', { at: 0, cause: null }), { at: 80 }),

  // --- Timeouts that only the timing shows. ---
  problem('timeout-client', 'script that gave up after 30 seconds',
    failed('net::ERR_ABORTED', 'timeout-client', { type: 'xhr', time: 30000, timings: { wait: 29900 } })),
  problem('timeout-client', 'script that gave up, all of it recorded as blocked',
    failed('net::ERR_ABORTED', 'timeout-client', { type: 'fetch', time: 30000, timings: { blocked: 30000, send: 0, wait: 0, receive: 0 } })),
  problem('timeout-client', 'page that the user stopped while it hung',
    failed('net::ERR_ABORTED', 'timeout-client', { type: 'document', time: 45000, timings: { wait: 44900 } })),
  confusing('timeout-client', 'long poll that the page closed',
    failed('net::ERR_ABORTED', null, { type: 'xhr', url: APP + '/signalr/poll?transport=longPolling', time: 30000, timings: { wait: 29900 } })),
  confusing('timeout-client', 'request stopped before it had waited long',
    failed('net::ERR_ABORTED', null, { type: 'fetch', time: 9000, timings: { wait: 8900 } })),
  confusing('timeout-client', 'long download stopped after the server had answered',
    failed('net::ERR_ABORTED', null, { status: 200, type: 'document', time: 12000, timings: { wait: 11900 } })),

  // --- Redirects to a sign-in page. ---
  problem('auth-redirect-api', 'expired session of an API call', { status: 302, type: 'fetch', location: SIGN_IN, cause: 'auth-redirect-api' }),
  problem('auth-redirect-api', 'API call sent to the sign-in page of the app',
    { status: 302, type: 'xhr', location: '/Account/Login?ReturnUrl=%2Fapi%2Fitems', cause: 'auth-redirect-api' }),
  problem('auth-redirect-api', 'API call sent to an identity provider with 307',
    { method: 'POST', status: 307, type: 'fetch', location: 'https://sample.okta.com/oauth2/v1/authorize?client_id=sample', cause: 'auth-redirect-api' }),
  problem('auth-redirect-api', 'API polled three times after the session ended',
    ...[0, 2000, 4000].map((at) => ({ status: 302, type: 'fetch', location: SIGN_IN, at, cause: 'auth-redirect-api' }))),
  problem('auth-redirect', 'page opened after the session expired', { url: APP + '/reports', status: 302, type: 'document', location: SIGN_IN, cause: 'auth-redirect' }),
  problem('auth-redirect-loop', 'page that bounces between the app and its sign-in host',
    ...[0, 1500, 3000].flatMap((at) => [
      { url: APP + '/home', status: 302, type: 'document', location: SIGN_IN, at, cause: 'auth-redirect-loop' },
      { url: SIGN_IN, status: 302, type: 'document', location: APP + '/home', at: at + 500 },
    ])),
  problem('auth-redirect', 'session that expires every half hour is no loop',
    ...[0, 1800000, 3600000].map((at) => ({ url: APP + '/reports', status: 302, type: 'document', location: SIGN_IN, at, cause: 'auth-redirect' }))),
  // The same redirect as an expired session, and the rules cannot tell them apart.
  confusing('auth-redirect', 'first visit of a signed-out user', { url: APP + '/', status: 302, type: 'document', location: SIGN_IN, cause: null }),
  confusing('auth-redirect', 'return from the sign-in host', { url: SIGN_IN, status: 302, type: 'document', location: APP + '/signin-oidc', cause: null }),
  confusing('auth-redirect', 'step inside the sign-in flow', { url: APP + '/login', status: 302, type: 'document', location: SIGN_IN, cause: null }),
  confusing('auth-redirect', 'sign-in callback that returns to the app', { method: 'POST', url: APP + '/signin-oidc', status: 302, type: 'document', location: APP + '/home', cause: null }),
  confusing('auth-redirect', 'sign-out that ends on the sign-in page', { url: APP + '/logout', status: 302, type: 'document', location: APP + '/login', cause: null }),
  confusing('auth-redirect', 'sign-out sent on to the identity provider', { url: APP + '/account/end-session', status: 302, type: 'document', location: SIGN_OUT, cause: null }),
  confusing('auth-redirect-api', 'sign-out from a script sent on to the identity provider',
    { method: 'POST', url: APP + '/api/session/end', status: 302, type: 'fetch', location: 'https://sample.auth0.com/v2/logout?client_id=sample', cause: null }),
  confusing('auth-redirect', 'plain redirect', { status: 302, type: 'document', location: APP + '/new-home', cause: null }),
  confusing('auth-redirect', 'redirect whose query mentions login', { status: 302, type: 'fetch', location: APP + '/home?from=/login', cause: null }),
  confusing('auth-redirect', 'path that only contains a sign-in word', { status: 302, type: 'document', location: APP + '/authors/blogin', cause: null }),
  confusing('auth-redirect', 'host that only resembles a sign-in host', { status: 302, type: 'fetch', location: 'https://notokta.com/start', cause: null }),
  confusing('auth-redirect-api', 'download sent on to a file store', { status: 302, type: 'fetch', location: 'https://files.example.test/blob/report.csv', cause: null }),

  // --- Delays. ---
  problem('slow-dns', 'slow name lookup', { time: 1600, timings: { dns: 1500 }, cause: 'slow-dns' }),
  problem('slow-connect', 'slow connection', { time: 4200, timings: { connect: 4000, ssl: 3000 }, cause: 'slow-connect' }),
  problem('slow-server', 'slow server', { time: 9000, timings: { wait: 8800 }, cause: 'slow-server' }),
  problem('slow-server', 'report that takes a minute', { type: 'fetch', time: 60000, timings: { wait: 59500 }, cause: 'slow-server' }),
  problem('slow-server', 'slow answer that is not modified', { status: 304, time: 7000, timings: { wait: 6900 }, cause: 'slow-server' }),
  problem('slow-server', 'slow lookup and slow server', { time: 9000, timings: { dns: 1200, wait: 7000 }, cause: 'slow-server', also: ['slow-dns'] }),
  problem('slow-dns', 'lookup of exactly one second', { time: 1100, timings: { dns: 1000 }, cause: 'slow-dns' }),
  problem('slow-connect', 'connection of exactly three seconds', { time: 3100, timings: { connect: 3000, ssl: 1500 }, cause: 'slow-connect' }),
  problem('slow-server', 'wait of exactly five seconds', { time: 6000, timings: { wait: 5000 }, cause: 'slow-server' }),
  confusing('slow-server', 'request that queued in the browser', { time: 9500, timings: { blocked: 9000, wait: 300 }, cause: null, only: 'har' }),
  confusing('slow-server', 'WebSocket that stayed open',
    { status: 101, type: 'websocket', url: 'wss://app.example.test/live', time: 120000, timings: { wait: 119000 }, cause: null, only: 'har' }),
  normal('slow-server', 'quick answer', { time: 120, timings: { wait: 100 }, cause: null }),
  confusing('slow-server', 'event stream', { type: 'eventsource', mimeType: 'text/event-stream', time: 90000, timings: { wait: 80000 }, cause: null }),
  confusing('slow-server', 'long poll', { type: 'xhr', url: APP + '/signalr/poll?transport=longPolling', time: 30000, timings: { wait: 29900 }, cause: null }),
  confusing('slow-server', 'gRPC stream', { method: 'POST', type: 'fetch', mimeType: 'application/grpc-web+proto', time: 40000, timings: { wait: 39000 }, cause: null }),
  confusing('slow-server', 'video', { status: 206, type: 'media', mimeType: 'video/mp4', time: 20000, timings: { wait: 9000, receive: 10000 }, cause: null }),
  confusing('slow-server', 'long download with a quick answer', { time: 60000, timings: { wait: 300, receive: 59000 }, cause: null }),
  confusing('slow-server', 'large upload', { method: 'POST', time: 26000, timings: { send: 22000, wait: 3000 }, cause: null }),
  confusing('slow-server', 'wait that is a small part of a long request', { time: 60000, timings: { wait: 6000, receive: 53000 }, cause: null }),
  confusing('slow-server', 'timings just below every limit', { time: 8900, timings: { dns: 999, connect: 2999, wait: 4900 }, cause: null }),
  confusing('slow-server', 'slow answer from the cache', { fromCache: 'disk', time: 9000, timings: { wait: 8800 }, cause: null, only: 'har' }),
  // No answer arrived and nothing says why, so the wait names no server.
  problem('slow-server', 'request that never got an answer and has no error',
    { status: 0, time: 8000, timings: { wait: 7900, receive: -1 }, cause: 'other:no-answer', only: 'har' }),
];

function expand(request, index) {
  const status = request.status ?? 200;
  const url = request.url || APP + '/api/items';
  const responseHeaders = { ...(request.location ? { Location: request.location } : {}), ...request.responseHeaders };
  const dest = FETCH_DEST[request.type];
  return {
    ...request,
    method: request.method || 'GET',
    url,
    status,
    statusText: request.statusText ?? STATUS_TEXT[status] ?? '',
    start: START + (request.at ?? index * 10),
    time: request.time ?? 80,
    mimeType: request.mimeType || 'application/json',
    requestHeaders: { ...(dest ? { 'Sec-Fetch-Dest': dest } : {}), ...request.requestHeaders },
    responseHeaders,
    timings: { blocked: 1, dns: -1, connect: -1, ssl: -1, send: 1, wait: 70, receive: 8, ...request.timings },
  };
}

const listHeaders = (source) => Object.entries(source).map(([name, value]) => ({ name, value }));

// One entry as Chromium DevTools writes it into a HAR file.
function toHarEntry(request) {
  return {
    startedDateTime: new Date(request.start).toISOString(),
    time: request.time,
    ...(request.type ? { _resourceType: request.type } : {}),
    ...(request.fromCache ? { _fromCache: request.fromCache } : {}),
    request: {
      method: request.method, url: request.url, httpVersion: 'HTTP/1.1', headers: listHeaders(request.requestHeaders),
      queryString: [], cookies: [], headersSize: -1, bodySize: 0,
      ...(request.postData ? { postData: { mimeType: 'application/x-www-form-urlencoded', text: request.postData } } : {}),
    },
    response: {
      status: request.status, statusText: request.status ? request.statusText : '', httpVersion: 'HTTP/1.1',
      headers: listHeaders(request.responseHeaders), cookies: [],
      content: { size: 0, mimeType: request.status ? request.mimeType : 'x-unknown' },
      redirectURL: request.location || '', headersSize: -1, bodySize: 0,
      ...(request.error ? { _error: request.error } : {}),
    },
    cache: {},
    timings: request.timings,
  };
}

function toHarText(requests) {
  return JSON.stringify({ log: { version: '1.2', creator: { name: 'WebInspector', version: '537.36' }, pages: [], entries: requests.map(toHarEntry) } });
}

const phase = (value) => (value > 0 ? value : 0);
// Fiddler writes local time with seven fractional digits.
const sazTime = (epoch) => new Date(epoch + 9 * 3600 * 1000).toISOString().replace('Z', '0000+09:00');

// The three files Fiddler keeps for one session.
function toSazSession(request) {
  const { timings } = request;
  const ssl = phase(timings.ssl);
  const serverConnected = request.start + phase(timings.dns) + phase(timings.connect);
  const gotRequest = serverConnected + phase(timings.send);
  const beginResponse = gotRequest + phase(timings.wait);
  const doneResponse = beginResponse + phase(timings.receive);
  const timers = {
    ClientConnected: sazTime(request.start),
    ClientBeginRequest: sazTime(request.start),
    GotRequestHeaders: sazTime(request.start),
    ClientDoneRequest: sazTime(request.start),
    GatewayTime: '0',
    DNSTime: String(phase(timings.dns)),
    TCPConnectTime: String(phase(timings.connect) - ssl),
    HTTPSHandshakeTime: String(ssl),
    ServerConnected: sazTime(serverConnected),
    FiddlerBeginRequest: sazTime(serverConnected),
    ServerGotRequest: sazTime(gotRequest),
    ServerBeginResponse: sazTime(beginResponse),
    ServerDoneResponse: sazTime(doneResponse),
    ClientBeginResponse: sazTime(doneResponse),
    ClientDoneResponse: sazTime(request.start + request.time),
  };
  const lines = (first, headers) => [first, ...Object.entries(headers).map(([name, value]) => name + ': ' + value), '', ''].join('\r\n');
  const host = request.method === 'CONNECT' ? request.url : new URL(request.url).host;
  return {
    client: lines(request.method + ' ' + request.url + ' HTTP/1.1', {
      Host: host, ...request.requestHeaders,
      ...(request.postData ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(request.postData.length) } : {}),
    }) + (request.postData || ''),
    server: lines('HTTP/1.1 ' + request.status + ' ' + request.statusText, { 'Content-Type': request.mimeType, 'Content-Length': '0', ...request.responseHeaders }),
    metadata: '<?xml version="1.0" encoding="utf-8"?>\r\n<Session SID="1" BitFlags="0">\r\n  <SessionTimers ' +
      Object.entries(timers).map(([name, value]) => name + '="' + value + '"').join(' ') + ' />\r\n  <SessionFlags />\r\n</Session>',
  };
}

// A SAZ holds what crossed the proxy: no browser error code, no cache hit.
const fitsSaz = (testCase) => testCase.requests.every((request) => !request.error && request.only !== 'har' && (request.status ?? 200) > 0);

function listCases(cases = CASES) {
  return cases.map((testCase) => ({ ...testCase, requests: testCase.requests.map(expand) }));
}

const isOther = (cause) => typeof cause === 'string' && cause.startsWith('other:');

// A finding that is true of the request and says less than its cause: the
// rule for the cause reads a challenge or a body, and without that evidence
// the rule for the bare status answers. It is neither a hit nor a false claim.
const COARSER = {
  'auth-step-up': ['auth-required'],
  'auth-token-refused': ['auth-required'],
  'auth-insufficient-scope': ['access-denied'],
};

/**
 * Judges the first finding of every labelled request.
 * `judged` is one item per labelled request: { name, rule, kind, cause, top, verdict }.
 * Verdicts: correct, silent (nothing is wrong and nothing was named), missed
 * (a cause exists and nothing was named), coarser (see COARSER), wrong-likely
 * and wrong-possible (a cause was named that is not the cause, or nothing is
 * wrong at all).
 */
function judge(testCase, findingsPerRequest) {
  return testCase.requests.flatMap((request, index) => {
    if (!('cause' in request)) return [];
    const top = findingsPerRequest[index][0] || null;
    let verdict;
    if (!top) verdict = request.cause === null ? 'silent' : 'missed';
    else if (top.id === request.cause || (request.also || []).includes(top.id)) verdict = 'correct';
    else if ((COARSER[request.cause] || []).includes(top.id)) verdict = 'coarser';
    else verdict = top.confidence === 'likely' ? 'wrong-likely' : 'wrong-possible';
    return [{ name: testCase.name, rule: testCase.rule, kind: testCase.kind, cause: request.cause, top: top && top.id, verdict }];
  });
}

/**
 * Accuracy: of the requests that have a cause, the share whose first finding
 * names it. A cause that no rule can name counts as a request with a cause.
 * False assertion: of all labelled requests, the share whose first finding is
 * wrong and is shown as "likely". A wrong "possible" finding is counted apart.
 */
function score(judged) {
  const count = (verdict) => judged.filter((item) => item.verdict === verdict).length;
  const withCause = judged.filter((item) => item.cause !== null);
  const correct = count('correct');
  return {
    requests: judged.length,
    withCause: withCause.length,
    withoutCause: judged.length - withCause.length,
    unnameable: withCause.filter((item) => isOther(item.cause)).length,
    correct,
    missed: count('missed'),
    coarser: count('coarser'),
    silent: count('silent'),
    wrongLikely: count('wrong-likely'),
    wrongPossible: count('wrong-possible'),
    accuracy: withCause.length ? correct / withCause.length : 0,
    falseAssertionRate: judged.length ? count('wrong-likely') / judged.length : 0,
    hedgedWrongRate: judged.length ? count('wrong-possible') / judged.length : 0,
  };
}

module.exports = {
  CASES, APP, API, SIGN_IN, STATUS_TEXT, problem, normal, confusing, failed, preflight, challenge, corsRequest,
  listCases, toHarEntry, toHarText, toSazSession, fitsSaz, judge, score,
};
