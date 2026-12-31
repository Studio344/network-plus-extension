'use strict';

/**
 * Labelled requests for four questions where a harmless request and a real
 * problem look alike: 401 answers, long waits, sign-in callbacks that fail,
 * and dropped connections. The author had not seen the rules and did not run
 * them on these cases. diagnostic-validation.js explains the labels.
 *
 * Every request is synthetic. The addresses follow the habits of well-known
 * frameworks and products; the hosts are reserved example names or public
 * sign-in hosts.
 */

const { APP, API, SIGN_IN, problem, normal, confusing, failed } = require('./diagnostic-validation.js');

const page = (more) => ({ type: 'document', mimeType: 'text/html', ...more });
const call = (more) => ({ type: 'fetch', ...more });
const slow = (wait, more) => call({ time: wait + 60, timings: { wait }, ...more });
// The sign-in page sends the browser back to the app.
const sentBack = (address, more) => page({ url: SIGN_IN, status: 302, location: APP + address, at: 0, ...more });

const STAGE_4_CASES = [
  // --- 401: the page asks who is signed in, and nobody is. ---
  confusing('auth-required', 'home page of a guest that asks the backend for its user',
    page({ url: APP + '/', at: 0, cause: null }),
    call({ url: APP + '/bff/user', status: 401, at: 350, requestHeaders: { 'X-CSRF': '1' }, cause: null })),
  confusing('auth-required', 'session check of a sign-in library for a guest',
    call({ url: APP + '/_allauth/browser/v1/auth/session', status: 401, cause: null })),
  confusing('auth-required', 'guest check on a hosted app with built-in sign-in',
    call({ url: APP + '/.auth/me', status: 401, cause: null })),
  // The script tries to renew a session at every start, and a guest has none.
  confusing('auth-required', 'session renewal tried at start by a guest',
    page({ url: APP + '/pricing', at: 0, cause: null }),
    call({ method: 'POST', url: APP + '/api/auth/refresh', status: 401, at: 400, cause: null }),
    call({ url: API + '/v1/plans', at: 600, cause: null })),

  // --- 401: somebody should be signed in, or has to be. ---
  problem('auth-required', 'user lookup with a revoked access token',
    call({
      url: API + '/api/v4/user', status: 401, requestHeaders: { Authorization: 'Bearer sample' },
      responseHeaders: { 'WWW-Authenticate': 'Bearer realm="api", error="invalid_token"' }, cause: 'auth-required',
    })),
  // The same address as for the guest above, but here a session was lost.
  problem('auth-required', 'user lookup that worked until the session ended',
    call({ url: APP + '/bff/user', at: 0, requestHeaders: { 'X-CSRF': '1' }, cause: null }),
    call({ url: API + '/v1/invoices', at: 200, cause: null }),
    call({ url: APP + '/bff/user', status: 401, at: 240000, requestHeaders: { 'X-CSRF': '1' }, cause: 'auth-required' })),
  problem('auth-required', 'order sent to a shop without signing in',
    call({ method: 'POST', url: APP + '/wp-json/wc/v3/orders', status: 401, cause: 'auth-required' })),
  // The password is accepted each time, but the browser does not keep the
  // cookie. Only the first check comes before any sign-in.
  problem('auth-required', 'accepted password that never leads to a session',
    call({ url: APP + '/rest/auth/1/session', status: 401, at: 0, cause: null }),
    ...[4000, 12000, 20000].flatMap((at) => [
      call({ method: 'POST', url: APP + '/login', at, cause: null }),
      call({ url: APP + '/rest/auth/1/session', status: 401, at: at + 300, cause: 'auth-required' }),
      page({ url: APP + '/login', at: at + 600 }),
    ])),

  // --- Long waits: the server holds the answer until there is news. ---
  confusing('slow-server', 'chat client that waits for the next sync',
    slow(30000, { url: API + '/_matrix/client/v3/sync?since=sample&timeout=30000', cause: null })),
  confusing('slow-server', 'blocking query of a configuration store',
    slow(60000, { url: API + '/v1/kv/web/config?index=4182&wait=60s', cause: null })),
  // The address says nothing. The equal waits, one right after the other, do.
  confusing('slow-server', 'order page that keeps one request open at a time',
    ...[0, 25100, 50200].map((at) => slow(25000, { url: APP + '/api/orders/4182/state', at, cause: null }))),
  // Answered when the phone has scanned the code, so the person sets the time.
  confusing('slow-server', 'sign-in by phone that waits for the scan',
    slow(17400, { url: APP + '/connect/qrcode/check?uuid=sample', cause: null })),

  // --- Long waits: the server is slow. ---
  problem('slow-server', 'notification list that loads slowly',
    slow(9200, { url: APP + '/api/notifications?page=1&per_page=20', cause: 'slow-server' })),
  problem('slow-server', 'message search over a large mailbox',
    slow(14300, { url: API + '/v2/messages/search?q=invoice&limit=50', cause: 'slow-server' })),
  problem('slow-server', 'admin page that lists failed jobs',
    slow(11800, { type: 'document', mimeType: 'text/html', url: APP + '/admin/jobs?status=failed', cause: 'slow-server' })),
  // The client asks once for a list of released versions; nothing is awaited.
  problem('slow-server', 'slow list of available updates',
    slow(7600, { url: APP + '/api/updates/available?channel=stable', cause: 'slow-server' }),
    call({ url: APP + '/api/settings', at: 8000, cause: null })),
  problem('slow-server', 'heavy GraphQL query',
    slow(12500, { method: 'POST', url: API + '/graphql', cause: 'slow-server' })),

  // --- Callbacks that fail because the sign-in itself failed. ---
  problem('auth-flow-denied', 'refused consent that the callback answers with a server error',
    sentBack('/auth/microsoft/callback?error=access_denied&error_description=sample&state=sample', { cause: 'auth-flow-denied' }),
    page({ url: APP + '/auth/microsoft/callback?error=access_denied&error_description=sample&state=sample', status: 500, at: 250, cause: 'auth-flow-denied' })),
  problem('auth-flow-denied', 'refused sign-in at a sign-in proxy, captured alone',
    page({ url: APP + '/oauth2/callback?error=access_denied&state=sample', status: 403, cause: 'auth-flow-denied' })),
  problem('auth-flow-error', 'unknown scope that the callback answers with a bad request',
    sentBack('/api/auth/callback/azure-ad?error=invalid_scope&error_description=sample&state=sample', { cause: 'auth-flow-error' }),
    page({ url: APP + '/api/auth/callback/azure-ad?error=invalid_scope&error_description=sample&state=sample', status: 400, at: 250, cause: 'auth-flow-error' })),
  problem('auth-flow-error', 'client that may not use this flow, callback captured alone',
    page({ url: APP + '/login/oauth2/code/azure?error=unauthorized_client&error_description=sample&state=sample', status: 500, cause: 'auth-flow-error' })),

  // --- Server failures at addresses that look like a failed sign-in. ---
  // `error` and `state` are filters of the log page, and its query crashes.
  problem('server-error', 'log page filtered by an error that crashes',
    page({ url: APP + '/admin/logs?error=server_error&state=open', status: 500, cause: 'server-error' })),
  // The payment was declined, which the shop should handle. It crashes instead.
  problem('server-error', 'payment return page that crashes',
    page({ url: APP + '/checkout/payment/callback?error=access_denied&order=4182', status: 500, cause: 'server-error' })),
  problem('server-error', 'sign-in that succeeds and a callback with a bug',
    sentBack('/users/auth/openid_connect/callback?code=sample&state=sample', { cause: null }),
    page({ url: APP + '/users/auth/openid_connect/callback?code=sample&state=sample', status: 500, at: 250, cause: 'server-error' })),
  problem('server-bad-gateway', 'sign-in callback while the app is restarting',
    sentBack('/oauth2/callback?code=sample&state=sample', { cause: null }),
    page({ url: APP + '/oauth2/callback?code=sample&state=sample', status: 502, at: 250, cause: 'server-bad-gateway' })),
  // Two failures: the sign-in returned an error, and the app was not there to
  // read it. The 502 comes from the gateway, so it is named first.
  problem('server-bad-gateway', 'sign-in error that arrives while the app is down',
    sentBack('/auth/callback?error=server_error&state=sample', { cause: 'auth-flow-error' }),
    page({ url: APP + '/auth/callback?error=server_error&state=sample', status: 502, at: 250, cause: 'server-bad-gateway', also: ['auth-flow-error'] })),

  // --- Connections that really dropped. ---
  // The server had accepted earlier parts of the same size, so size is no reason.
  problem('connection-dropped', 'resumable upload cut off by the network',
    call({ method: 'PATCH', url: APP + '/files/sample', status: 204, at: 0, time: 6200, timings: { send: 6000, wait: 150 }, requestHeaders: { 'Upload-Offset': '0', 'Content-Length': '5242880' }, cause: null }),
    failed('net::ERR_CONNECTION_RESET', 'connection-dropped', {
      method: 'PATCH', url: APP + '/files/sample', type: 'fetch', at: 6300, time: 3100,
      requestHeaders: { 'Upload-Offset': '5242880', 'Content-Length': '5242880' },
    })),
  // The server process ends while it handles a form of a few bytes.
  problem('connection-dropped', 'small form whose server process crashes',
    failed('net::ERR_EMPTY_RESPONSE', 'connection-dropped', {
      method: 'POST', url: APP + '/contact', type: 'document', time: 1400, requestHeaders: { 'Content-Length': '50' }, postData: 'name=sample&message=sample&topic=sample&lang=en-us',
    })),
  problem('connection-dropped', 'installer download that stops halfway',
    failed('net::ERR_CONNECTION_CLOSED', 'connection-dropped', {
      url: 'https://downloads.example.test/releases/setup-4.2.0.exe', status: 200, type: 'document', mimeType: 'application/octet-stream',
      time: 48000, timings: { wait: 120, receive: 47800 }, responseHeaders: { 'Content-Length': '734003200' },
    })),
  normal('connection-dropped', 'large download that completes',
    { url: 'https://downloads.example.test/releases/setup-4.2.1.exe', type: 'document', mimeType: 'application/octet-stream',
      time: 52000, timings: { wait: 130, receive: 51800 }, responseHeaders: { 'Content-Length': '734003200' }, cause: null }),
];

module.exports = { STAGE_4_CASES };
