'use strict';

/**
 * A harder validation set for the diagnosis rules. The first set
 * (diagnostic-validation.js) was written beside the rules by the same hands
 * and through one writer, the HAR of Chromium DevTools. This file adds two
 * things, and changes no label of the first set:
 *
 *   - STAGE_3_CASES: more labelled requests, written before the rules were
 *     run on them: sign-in flows, several causes at once, and requests that
 *     look wrong and are not. A label was not changed after a rule got it
 *     wrong; such a request stays in the lists of the test as a mistake.
 *   - PROFILES: every case of both sets, written again as another tool
 *     writes a capture and in other surroundings. A profile renames hosts,
 *     adds headers that say nothing about the cause, mixes unrelated
 *     requests in, and leaves out what its tool does not record. None of
 *     that changes what went wrong, so a variant keeps the label of its
 *     case. Where the evidence is gone the rules are expected to miss.
 *
 * Every request is synthetic. The profiles follow what the tools are known
 * to write; they are no samples of real files.
 */

const {
  APP, API, SIGN_IN, STATUS_TEXT, problem, normal, confusing, failed, preflight, challenge, corsRequest,
} = require('./diagnostic-validation.js');
const { samlPost } = require('./diagnostic-captures.js');

const CALLBACK = APP + '/signin-oidc';
const TOKEN = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const AUTHORIZE = 'https://sample.okta.com/oauth2/default/v1/authorize?client_id=sample&response_type=code&state=sample';
const COMPANY_AUTHORIZE = 'https://id.example.test/as/start?response_type=code&client_id=sample&redirect_uri=sample';
const ACS = APP + '/saml/acs';

const page = (more) => ({ type: 'document', ...more });
const returned = (query, more) => page({ url: SIGN_IN, status: 302, location: CALLBACK + query, ...more });
const arrived = (query, more) => page({ url: CALLBACK + query, status: 302, location: APP + '/error', ...more });
const samlResponse = (status, nested, more) => page({ method: 'POST', url: ACS, status: 302, location: APP + '/error', postData: samlPost(status, nested), ...more });
const tokenRequest = (grant, more) => ({ method: 'POST', url: TOKEN, type: 'fetch', status: 400, postData: 'grant_type=' + encodeURIComponent(grant) + '&client_id=sample', ...more });
const bearer = (status, error, more) => ({ status, type: 'fetch', responseHeaders: { 'WWW-Authenticate': 'Bearer realm="api", error="' + error + '"' }, ...more });
const DENIED = '?error=access_denied&error_description=sample&state=sample';

const STAGE_3_CASES = [
  // --- What an authorization server sends back in place of a code. ---
  problem('auth-flow-denied', 'consent refused at the identity provider',
    returned(DENIED, { at: 0, cause: 'auth-flow-denied' }), arrived(DENIED, { at: 300, cause: 'auth-flow-denied' })),
  problem('auth-flow-denied', 'refused sign-in posted to the app as a form',
    page({ method: 'POST', url: CALLBACK, status: 302, location: APP + '/error', postData: DENIED.slice(1), cause: 'auth-flow-denied' })),
  problem('auth-flow-error', 'scope that the authorization server does not know',
    returned('?state=sample&error=invalid_scope', { url: AUTHORIZE, cause: 'auth-flow-error' })),
  problem('auth-flow-error', 'authorization server that is not available',
    returned('?error=temporarily_unavailable&state=sample', { cause: 'auth-flow-error' })),
  problem('auth-flow-error', 'error returned in the fragment of the redirect',
    page({ url: SIGN_IN, status: 302, location: APP + '/#error=unauthorized_client&state=sample', cause: 'auth-flow-error' })),
  problem('auth-flow-error', 'callback with an error that the app answers with a server error',
    arrived('?error=server_error&state=sample', { status: 500, location: undefined, cause: 'auth-flow-error' })),
  // A wrong redirect URI cannot be sent back to it, so the provider shows a page.
  problem('auth-flow-error', 'error page that the identity provider shows itself',
    page({ url: SIGN_IN, mimeType: 'text/html', cause: 'other:provider-error-page' })),
  confusing('auth-flow-error', 'silent sign-in check without a session',
    returned('?error=login_required&state=sample', { url: SIGN_IN + '&prompt=none', at: 0, cause: null }),
    page({ url: CALLBACK + '?error=login_required&state=sample', at: 200, cause: null })),
  confusing('auth-flow-error', 'silent token renewal that needs the user',
    returned('?error=interaction_required&error_description=sample&state=sample', { url: SIGN_IN + '&prompt=none', cause: null })),
  normal('auth-flow-error', 'sign-in that returns a code',
    returned('?code=sample&state=sample', { at: 0, cause: null }),
    page({ url: CALLBACK + '?code=sample&state=sample', status: 302, location: APP + '/home', at: 200, cause: null })),
  confusing('auth-flow-error', 'search page whose query is named error', page({ url: APP + '/search?error=access_denied&page=2', cause: null })),
  confusing('auth-flow-error', 'report filter with an error and a state field', { url: APP + '/reports?error=timeout&state=open', cause: null }),
  // The two failures above that stand alone, captured with the request that led to them.
  problem('auth-flow-error', 'sign-in page that returns an error to a callback that then fails',
    returned('?error=server_error&state=sample', { at: 0, cause: 'auth-flow-error' }),
    arrived('?error=server_error&state=sample', { at: 300, status: 500, location: undefined, cause: 'auth-flow-error' })),
  problem('auth-flow-denied', 'refused sign-in that the sign-in page posts to the app',
    page({ method: 'POST', url: CALLBACK, status: 302, location: APP + '/error', postData: DENIED.slice(1),
      requestHeaders: { Origin: new URL(SIGN_IN).origin }, cause: 'auth-flow-denied' })),
  // What the review of the rules asked about: pages and forms of the app itself, and flows that are no failure.
  confusing('auth-flow-error', 'job list filtered by an error and a state', page({ url: APP + '/jobs?error=server_error&state=open', cause: null })),
  confusing('auth-flow-denied', 'feedback form with a field named error',
    page({ method: 'POST', url: APP + '/feedback', postData: 'error=access_denied&error_description=sample', requestHeaders: { Origin: APP }, cause: null })),
  confusing('auth-flow-denied', 'password reset link of Azure AD B2C',
    returned('?error=access_denied&error_description=AADB2C90118%3A+sample&state=sample', { cause: null })),
  confusing('auth-token-refused', 'device sign-in that polls with the short grant name', tokenRequest('device_code', { cause: null })),

  // --- SAML responses posted to the app. ---
  problem('auth-saml-failed', 'SAML sign-in that the identity provider refused', samlResponse('Responder', 'AuthnFailed', { cause: 'auth-saml-failed' })),
  problem('auth-saml-failed', 'SAML request that the identity provider could not accept',
    samlResponse('Requester', '', { url: APP + '/Shibboleth.sso/SAML2/POST', status: 200, location: undefined, cause: 'auth-saml-failed' })),
  problem('auth-saml-failed', 'SAML failure that the app answers with a server error',
    samlResponse('Responder', 'RequestDenied', { status: 500, location: undefined, cause: 'auth-saml-failed' })),
  normal('auth-saml-failed', 'SAML sign-in that succeeded', samlResponse('Success', '', { location: APP + '/home', cause: null })),
  confusing('auth-saml-failed', 'passive SAML check without a session', samlResponse('Responder', 'NoPassive', { location: APP + '/', cause: null })),
  // A wrong certificate, audience or clock: the response says Success and the app refuses it.
  problem('auth-saml-failed', 'SAML response that the app does not accept',
    samlResponse('Success', '', { status: 403, location: undefined, cause: 'other:saml-validation' })),

  // --- Token requests. ---
  problem('auth-token-refused', 'refresh token that expired', tokenRequest('refresh_token', { cause: 'auth-token-refused' })),
  problem('auth-token-refused', 'authorization code that was used twice',
    tokenRequest('authorization_code', { url: 'https://sample.okta.com/oauth2/default/v1/token', cause: 'auth-token-refused' })),
  problem('auth-token-refused', 'client with a wrong secret',
    tokenRequest('client_credentials', { url: 'https://id.example.test/realms/sample/protocol/openid-connect/token', status: 401, cause: 'auth-token-refused' })),
  // Some providers take the request as JSON, and the grant is then not read.
  problem('auth-token-refused', 'refused token request sent as JSON',
    { method: 'POST', url: 'https://sample.auth0.com/oauth/token', type: 'fetch', status: 400, cause: 'auth-token-refused' }),
  normal('auth-token-refused', 'token request that was granted', tokenRequest('authorization_code', { status: 200, cause: null })),
  confusing('auth-token-refused', 'device sign-in that polls before the user confirmed',
    ...[0, 5000, 10000].map((at) => tokenRequest('urn:ietf:params:oauth:grant-type:device_code', { at, cause: null })),
    tokenRequest('urn:ietf:params:oauth:grant-type:device_code', { status: 200, at: 15000, cause: null })),
  confusing('auth-token-refused', 'rejected form of an API that is no token endpoint',
    { method: 'POST', url: APP + '/api/v1/token', status: 400, postData: 'name=sample', cause: null }),

  // --- Bearer challenges. ---
  problem('auth-step-up', 'conditional access that asks for a new sign-in', bearer(401, 'insufficient_claims", claims="sample', { cause: 'auth-step-up' })),
  problem('auth-step-up', 'API that asks for a stronger sign-in', bearer(401, 'insufficient_user_authentication", acr_values="sample', { cause: 'auth-step-up' })),
  problem('auth-insufficient-scope', 'token without the scope the API needs', bearer(403, 'insufficient_scope", scope="items.write', { cause: 'auth-insufficient-scope' })),
  problem('auth-insufficient-scope', 'missing scope that only the body of the answer names',
    { url: 'https://graph.example.test/v1.0/items', status: 403, type: 'fetch', cause: 'auth-insufficient-scope' }),
  // The page asks who is signed in, and "nobody" is an answer it expects.
  confusing('auth-required', 'session probe of a visitor who is not signed in', { url: APP + '/api/me', status: 401, type: 'fetch', cause: null }),
  confusing('access-denied', 'probe for a feature the account does not have', { url: APP + '/api/features/admin', status: 403, type: 'fetch', cause: null }),

  // --- Redirects to a sign-in page. ---
  problem('auth-redirect-api', 'API call sent to an authorization request on a company host',
    { status: 302, type: 'fetch', location: COMPANY_AUTHORIZE, cause: 'auth-redirect-api' }),
  problem('auth-redirect-api', 'API call sent to a federation server',
    { status: 302, type: 'xhr', location: 'https://sts.example.test/adfs/ls/?wa=wsignin1.0', cause: 'auth-redirect-api' }),
  problem('auth-redirect-api', 'API call sent to the sign-in host of a cloud console',
    { status: 302, type: 'fetch', location: 'https://signin.aws.amazon.com/oauth?client_id=sample', cause: 'auth-redirect-api' }),
  // A sign-in and a sign-out request of SAML look the same in a redirect.
  problem('auth-redirect-api', 'API call sent to a company sign-in page with a SAML request',
    { status: 302, type: 'fetch', location: 'https://sso.example.test/app/start?SAMLRequest=sample&RelayState=sample', cause: 'auth-redirect-api' }),
  confusing('auth-redirect', 'authorization request that the user started from the app',
    page({ url: APP + '/account/connect', status: 302, location: COMPANY_AUTHORIZE, cause: null })),
  normal('auth-redirect', 'sign-in page itself', page({ url: SIGN_IN, mimeType: 'text/html', cause: null })),

  // --- Requests larger than the server accepts. ---
  problem('payload-too-large', 'upload larger than the server accepts', { method: 'POST', status: 413, cause: 'payload-too-large' }),
  problem('headers-too-large', 'cookies that grew too large', page({ status: 431, cause: 'headers-too-large' })),
  problem('headers-too-large', 'address longer than the server accepts', { status: 414, cause: 'headers-too-large' }),
  problem('headers-too-large', 'oversized headers that the server only calls a bad request', page({ status: 400, cause: 'headers-too-large' })),
  // The server answers 413 and closes; the browser reports the reset alone.
  problem('payload-too-large', 'upload that the server cuts off', failed('net::ERR_CONNECTION_RESET', 'payload-too-large', { method: 'POST', time: 900 })),

  // --- Answers that are held on purpose. ---
  confusing('slow-server', 'held answer that the client asked for',
    { type: 'fetch', url: APP + '/api/changes', time: 30000, timings: { wait: 29900 }, requestHeaders: { Prefer: 'wait=30' }, cause: null }),
  confusing('slow-server', 'long poll with a plain address',
    { type: 'fetch', url: APP + '/api/notifications/next', time: 55000, timings: { wait: 54900 }, cause: null }),

  // --- CORS. ---
  problem('cors-blocked', 'answer that names the origin and allows no credentials',
    failed('net::ERR_FAILED', 'cors-blocked', {
      ...corsRequest, status: 200, requestHeaders: { Origin: APP, Cookie: 'sid=sample' }, responseHeaders: { 'Access-Control-Allow-Origin': APP },
    })),
  confusing('cors-blocked', 'failure of a request with cookies that the answer allows',
    failed('net::ERR_FAILED', 'other:unknown', {
      ...corsRequest, status: 200, requestHeaders: { Origin: APP, Cookie: 'sid=sample' },
      responseHeaders: { 'Access-Control-Allow-Origin': APP, 'Access-Control-Allow-Credentials': 'true' },
    })),
  problem('cors-preflight', 'call listed before its refused preflight',
    failed('net::ERR_FAILED', 'cors-preflight', { ...corsRequest, method: 'DELETE', at: 0 }),
    preflight(401, { at: 8, cause: 'cors-preflight', requestHeaders: { Origin: APP, 'Access-Control-Request-Method': 'DELETE' } })),
  confusing('cors-preflight', 'failure after a preflight that was accepted',
    preflight(204, { at: 0, cause: null }), failed('net::ERR_FAILED', 'other:unknown', { ...corsRequest, method: 'PUT', at: 40 })),

  // --- Several things at once. ---
  problem('server-error', 'slow lookup before a server error', { status: 500, time: 1700, timings: { dns: 1500 }, cause: 'server-error' }),
  problem('rate-limited', 'rate limit behind a proxy sign-in',
    challenge(407, 'Negotiate', { at: 0, cause: null }), { status: 429, at: 90, cause: 'rate-limited' }),
  problem('auth-token-refused', 'expired token whose renewal is refused',
    bearer(401, 'invalid_token', { url: API + '/v1/items', at: 0, cause: 'auth-required' }),
    tokenRequest('refresh_token', { at: 200, cause: 'auth-token-refused' }),
    page({ url: APP + '/reports', status: 302, location: SIGN_IN, at: 600, cause: 'auth-redirect' })),
  problem('auth-redirect-loop', 'sign-in loop while the API answers 401',
    ...[0, 1500, 3000].flatMap((at) => [
      page({ url: APP + '/home', status: 302, location: SIGN_IN, at, cause: 'auth-redirect-loop' }),
      page({ url: SIGN_IN, status: 302, location: APP + '/home', at: at + 500 }),
    ]),
    { url: API + '/v1/me', status: 401, type: 'fetch', at: 700, cause: 'auth-required' }),
  problem('server-bad-gateway', 'bad gateway, then a retry that works', { status: 502, at: 0, cause: 'server-bad-gateway' }, { at: 1500, cause: null }),
  problem('dns-lookup', 'lookup failure, then the device goes offline',
    failed('net::ERR_NAME_NOT_RESOLVED', 'dns-lookup', { at: 0 }), failed('net::ERR_INTERNET_DISCONNECTED', 'offline', { at: 4000 })),
  problem('server-error', 'server error on a cross-origin call with cookies',
    failed('net::ERR_FAILED', 'server-error', { ...corsRequest, status: 500, requestHeaders: { Origin: APP, Cookie: 'sid=sample' } })),
  problem('server-unavailable', 'slow answer that ends as unavailable', { status: 503, time: 21000, timings: { wait: 20900 }, cause: 'server-unavailable' }),
  problem('auth-step-up', 'claims challenge whose new token is refused',
    bearer(401, 'insufficient_claims", claims="sample', { at: 0, cause: 'auth-step-up' }), tokenRequest('refresh_token', { at: 300, cause: 'auth-token-refused' })),
  problem('timeout-gateway', 'gateway timeout after a slow connection',
    { status: 504, time: 64000, timings: { connect: 4000, ssl: 1000, wait: 59900 }, cause: 'timeout-gateway' }),
  normal('status', 'accepted for later', { method: 'POST', status: 202, cause: null }),
];

// --- Profiles. ---

// A small generator with a fixed seed, so a variant is the same on every run.
function createRandom(text) {
  let state = 2166136261;
  for (const char of text) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const HOSTS = [['app.example.test', 'intranet.example.test'], ['api.example.test', 'services.example.test']];
const rename = (text) => (typeof text === 'string' ? HOSTS.reduce((value, [from, to]) => value.split(from).join(to), text) : text);
const renameValues = (headers) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, rename(value)]));

// Headers that a browser or a server adds to any request, whatever went wrong.
const REQUEST_NOISE = { Accept: '*/*', 'Accept-Language': 'ja,en;q=0.8', 'Accept-Encoding': 'gzip, br', 'User-Agent': 'Mozilla/5.0 (synthetic)', DNT: '1' };
const RESPONSE_NOISE = {
  Date: 'Mon, 02 Mar 2026 09:00:00 GMT', 'Cache-Control': 'no-store', 'X-Request-Id': 'sample-request', Server: 'nginx',
  Vary: 'Accept-Encoding', 'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': 'max-age=31536000',
};

function addNoise(headers, noise, random) {
  const names = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  const added = Object.entries(noise).filter(([name]) => !names.has(name.toLowerCase()) && random() < 0.6);
  // Some before and some after, since a rule must not depend on the order.
  const first = added.filter(() => random() < 0.5);
  return Object.fromEntries([...first, ...Object.entries(headers), ...added.filter((item) => !first.includes(item))]);
}

const lowerNames = (headers) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
const withoutNames = (headers, pattern) => Object.fromEntries(Object.entries(headers).filter(([name]) => !pattern.test(name)));

// Requests of the same page that have nothing to do with the case. They are
// not scored. One goes to the address of the case on another host, and one to
// the very same address long before and long after it, outside the time in
// which the rules compare requests.
function listBackground(requests, random) {
  const starts = requests.map((request) => request.start);
  const from = Math.min(...starts);
  const until = Math.max(...starts);
  const within = () => from + Math.floor(random() * (until - from + 50));
  const subject = requests.find((request) => 'cause' in request) || requests[0];
  const scene = (more) => ({
    method: 'GET', status: 200, statusText: '', time: 40, mimeType: 'application/json',
    requestHeaders: {}, responseHeaders: {}, timings: { blocked: 1, dns: -1, connect: -1, ssl: -1, send: 1, wait: 30, receive: 8 }, ...more,
  });
  const elsewhere = /^https?:/.test(subject.url) ? [scene({ url: subject.url.replace(/^(https?:\/\/)[^/]+/, '$1mirror.example.test'), method: subject.method, start: within() })] : [];
  const same = Object.fromEntries(Object.entries(subject).filter(([key]) => !['cause', 'also', 'error', 'location', 'postData', 'fromCache'].includes(key)));
  const sameAddress = (start) => scene({ ...same, status: 200, statusText: subject.method === 'CONNECT' ? 'Connection Established' : '', start, time: 40, requestHeaders: {}, responseHeaders: {}, timings: scene().timings });
  return [
    scene({ url: 'https://intranet.example.test/static/app.js', type: 'script', mimeType: 'text/javascript', start: within() }),
    scene({ url: 'https://intranet.example.test/api/profile', type: 'fetch', start: within() }),
    scene({ method: 'POST', url: 'https://stats.example.test/collect', status: 204, type: 'ping', start: within() }),
    ...elsewhere,
    sameAddress(from - 300000),
    sameAddress(until + 300000),
  ];
}

// What Firefox calls the failures of Chromium that it names one to one.
const GECKO_CODES = {
  ERR_NAME_NOT_RESOLVED: 'NS_ERROR_UNKNOWN_HOST',
  ERR_CONNECTION_REFUSED: 'NS_ERROR_CONNECTION_REFUSED',
  ERR_CONNECTION_RESET: 'NS_ERROR_NET_RESET',
  ERR_CONNECTION_TIMED_OUT: 'NS_ERROR_NET_TIMEOUT',
  ERR_TIMED_OUT: 'NS_ERROR_NET_TIMEOUT',
  ERR_INTERNET_DISCONNECTED: 'NS_ERROR_OFFLINE',
  ERR_PROXY_CONNECTION_FAILED: 'NS_ERROR_PROXY_CONNECTION_REFUSED',
  ERR_TOO_MANY_REDIRECTS: 'NS_ERROR_REDIRECT_LOOP',
  ERR_ABORTED: 'NS_BINDING_ABORTED',
};
const geckoCode = (error) => GECKO_CODES[String(error).replace(/^net::/, '').replace(/\..*$/, '')] || 'NS_ERROR_FAILURE';

const dropChromiumFields = (entry) => {
  delete entry._resourceType;
  delete entry.response._error;
  return entry;
};
const notFromCache = (testCase) => testCase.requests.every((request) => !request.fromCache);

/**
 * `request` rewrites one request of a case, `entry` the HAR entry made of it.
 * `accepts` leaves out a case that the tool of the profile cannot record.
 */
const PROFILES = {
  chromium: {
    title: 'Chromium over HTTP/2, in other surroundings',
    accepts: () => true,
    request: (request) => ({
      ...request,
      requestHeaders: lowerNames(request.requestHeaders),
      responseHeaders: lowerNames(request.responseHeaders),
    }),
    entry: (entry) => {
      entry.request.httpVersion = 'h2';
      entry.response.httpVersion = 'h2';
      return entry;
    },
  },
  // Firefox writes no error code, no resource type and no cache marker, and 0
  // for a phase that did not happen.
  firefox: {
    title: 'HAR as Firefox writes it',
    accepts: notFromCache,
    request: (request) => ({ ...request, requestHeaders: lowerNames(request.requestHeaders), responseHeaders: lowerNames(request.responseHeaders) }),
    entry: (entry) => {
      for (const name of Object.keys(entry.timings)) if (entry.timings[name] < 0) entry.timings[name] = 0;
      return dropChromiumFields(entry);
    },
  },
  // Playwright records a failure without an answer as status -1 and a text,
  // which is a Firefox code when Firefox ran the page.
  playwright: {
    title: 'HAR that Playwright records with Firefox',
    accepts: notFromCache,
    request: (request) => request,
    entry: (entry, request) => {
      if (request.error && !request.status) {
        entry.response.status = -1;
        entry.response._failureText = geckoCode(request.error);
      }
      return dropChromiumFields(entry);
    },
  },
  // A proxy or an older browser: HTTP/1.1, and none of the fields and request
  // headers that tell a script call from a page.
  plain: {
    title: 'plain HAR without browser fields',
    accepts: notFromCache,
    request: (request) => ({ ...request, requestHeaders: withoutNames(request.requestHeaders, /^sec-fetch-/i) }),
    entry: dropChromiumFields,
  },
};

const TIME_SHIFT = 137 * 24 * 3600 * 1000 + 4321;

/**
 * One case as a profile writes it: the requests of the case under other host
 * names and with more headers, in time order among unrelated requests.
 */
function buildVariant(testCase, profileKey) {
  const profile = PROFILES[profileKey];
  const random = createRandom(profileKey + '|' + testCase.name);
  const scored = testCase.requests.map((request) => {
    const moved = {
      ...request,
      url: rename(request.url),
      ...(request.location ? { location: rename(request.location) } : {}),
      start: request.start + TIME_SHIFT,
      // HTTP/2 has no reason phrase. A phrase that a tool wrote itself stays.
      statusText: request.statusText === (STATUS_TEXT[request.status] || '') ? '' : request.statusText,
      requestHeaders: addNoise(renameValues(request.requestHeaders), REQUEST_NOISE, random),
      responseHeaders: request.status ? addNoise(renameValues(request.responseHeaders), RESPONSE_NOISE, random) : renameValues(request.responseHeaders),
    };
    return profile.request(moved);
  });
  const requests = [...scored, ...listBackground(scored, random)]
    .map((request, index) => ({ request, index }))
    .sort((a, b) => a.request.start - b.request.start || a.index - b.index)
    .map((item) => item.request);
  return { ...testCase, name: testCase.name + ' [' + profileKey + ']', requests };
}

const CATEGORIES = [
  ['dns', /^dns-/], ['proxy', /^(?:proxy-|captive-portal$)/], ['tls', /^tls-/], ['blocked', /^blocked-/], ['cors', /^cors-/],
  ['timeout', /^timeout-/], ['connection', /^(?:connection-|offline$|network-changed$|protocol-error$)/], ['redirect', /^redirect-loop$/],
  ['server', /^(?:server-|rate-limited$)/], ['request', /-too-large$/], ['auth', /^(?:auth-|access-denied$)/], ['performance', /^slow-/],
];
// The family of rules a case tests: 'other' for a bare error code or status.
const categoryOf = (rule) => (CATEGORIES.find(([, pattern]) => pattern.test(rule)) || ['other'])[0];

module.exports = { STAGE_3_CASES, PROFILES, buildVariant, categoryOf };
