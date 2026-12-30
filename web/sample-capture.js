// @ts-check
// Network+ Web sample capture.
//
// A made-up checkout session, so a visitor can try the viewer without a file
// of their own. It ships as a script because the page policy refuses fetch,
// and it reaches the panel as a HAR file through the same import as a dropped
// capture. Every host is under the reserved .test name and no value is real.
(function () {
  'use strict';

  const START = Date.UTC(2026, 11, 24, 1, 0, 0);

  // Secret-shaped values are assembled here, so the repository holds no
  // literal that a secret scanner would report. They sign nothing.
  /**
   * @param {string} alphabet
   * @param {number} length
   * @returns {string}
   */
  const fill = (alphabet, length) => {
    let out = '';
    for (let index = 0; index < length; index += 1) out += alphabet[(index * 7 + 3) % alphabet.length];
    return out;
  };
  const ALNUM = 'aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zCfLiOqT';
  /** @param {unknown} value */
  const base64url = (value) =>
    window.btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const jwt = (/** @type {string} */ subject) =>
    [base64url({ alg: 'HS256', typ: 'JWT' }), base64url({ sub: subject }), fill(ALNUM, 43)].join('.');
  const EXPIRED_TOKEN = jwt('sample-shopper');
  const FRESH_TOKEN = jwt('sample-shopper-renewed');
  const COOKIE = 'sid=' + fill(ALNUM, 40) + '; theme=dark';

  /**
   * @typedef {object} SampleRequest
   * @property {number} at Milliseconds after the capture starts.
   * @property {string} [method]
   * @property {string} url
   * @property {number} status
   * @property {string} statusText
   * @property {string} type Chromium's resource type, which the Type column shows.
   * @property {string} mime
   * @property {string} [body] The response body.
   * @property {number} wait Milliseconds until the first byte.
   * @property {number} [receive]
   * @property {string} [token] Sent as a bearer token.
   * @property {unknown} [post] Sent as a JSON request body.
   * @property {Array<[string, string]>} [responseHeaders]
   */

  /**
   * @param {SampleRequest} sample
   * @param {number} index
   */
  const entry = (sample, index) => {
    const url = new URL(sample.url);
    const api = url.hostname !== 'static.example.test';
    const requestHeaders = [
      { name: 'accept', value: api ? 'application/json' : '*/*' },
      { name: 'user-agent', value: 'Mozilla/5.0 (sample capture)' },
    ];
    if (api) requestHeaders.push({ name: 'cookie', value: COOKIE });
    if (sample.token) requestHeaders.push({ name: 'authorization', value: 'Bearer ' + sample.token });
    const postText = sample.post === undefined ? '' : JSON.stringify(sample.post);
    if (postText) requestHeaders.push({ name: 'content-type', value: 'application/json' });
    const body = sample.body || '';
    const receive = sample.receive || 4;
    return {
      startedDateTime: new Date(START + sample.at).toISOString(),
      time: 3 + sample.wait + receive,
      request: {
        method: sample.method || 'GET',
        url: sample.url,
        httpVersion: 'HTTP/2',
        headers: requestHeaders,
        queryString: Array.from(url.searchParams, ([name, value]) => ({ name, value })),
        cookies: [],
        headersSize: -1,
        bodySize: postText.length,
        ...(postText ? { postData: { mimeType: 'application/json', text: postText } } : {}),
      },
      response: {
        status: sample.status,
        statusText: sample.statusText,
        httpVersion: 'HTTP/2',
        headers: [
          { name: 'content-type', value: sample.mime },
          { name: 'x-request-id', value: 'req-' + String(4100 + index) },
          ...(sample.responseHeaders || []).map(([name, value]) => ({ name, value })),
        ],
        cookies: [],
        content: { size: body.length, mimeType: sample.mime, text: body },
        redirectURL: '',
        headersSize: -1,
        bodySize: body.length,
      },
      cache: {},
      timings: { blocked: 1, dns: -1, connect: -1, ssl: -1, send: 2, wait: sample.wait, receive },
      _resourceType: sample.type,
    };
  };

  const json = (/** @type {unknown} */ value) => JSON.stringify(value);
  const order = { cartId: 'cart-7731', items: [{ sku: 'KB-104', quantity: 1 }], shipTo: 'Sample Street 1' };

  /** @type {SampleRequest[]} */
  const requests = [
    {
      at: 0,
      url: 'https://shop.example.test/checkout',
      status: 200,
      statusText: 'OK',
      type: 'document',
      mime: 'text/html',
      body: '<!doctype html><title>Checkout</title><main id="app"></main>',
      wait: 142,
      receive: 18,
    },
    {
      at: 190,
      url: 'https://static.example.test/assets/app.3f9a.css',
      status: 200,
      statusText: 'OK',
      type: 'stylesheet',
      mime: 'text/css',
      body: 'main{display:grid;gap:16px}',
      wait: 38,
    },
    {
      at: 196,
      url: 'https://static.example.test/assets/app.8c21.js',
      status: 200,
      statusText: 'OK',
      type: 'script',
      mime: 'text/javascript',
      body: 'document.getElementById("app").dataset.ready = "true";',
      wait: 71,
      receive: 22,
    },
    {
      at: 204,
      url: 'https://static.example.test/fonts/sample-sans.woff2',
      status: 404,
      statusText: 'Not Found',
      type: 'font',
      mime: 'text/plain',
      body: 'Not found',
      wait: 29,
    },
    {
      at: 330,
      url: 'https://api.example.test/v1/session',
      status: 200,
      statusText: 'OK',
      type: 'fetch',
      mime: 'application/json',
      body: json({ user: { id: 'u-1042', plan: 'standard' }, expiresInSeconds: 12 }),
      wait: 88,
      token: EXPIRED_TOKEN,
    },
    {
      at: 440,
      url: 'https://api.example.test/v1/cart?currency=USD&include=prices',
      status: 200,
      statusText: 'OK',
      type: 'fetch',
      mime: 'application/json',
      body: json({ id: 'cart-7731', currency: 'USD', items: [{ sku: 'KB-104', name: 'Keyboard', price: 89 }] }),
      wait: 121,
      token: EXPIRED_TOKEN,
    },
    {
      at: 452,
      url: 'https://api.example.test/v1/recommendations?limit=8',
      status: 200,
      statusText: 'OK',
      type: 'fetch',
      mime: 'application/json',
      body: json({
        items: [
          { sku: 'MS-220', name: 'Mouse' },
          { sku: 'PD-010', name: 'Desk pad' },
        ],
      }),
      wait: 2380,
      receive: 12,
      token: EXPIRED_TOKEN,
    },
    {
      at: 3900,
      method: 'POST',
      url: 'https://api.example.test/v1/orders',
      status: 503,
      statusText: 'Service Unavailable',
      type: 'fetch',
      mime: 'application/json',
      body: json({ error: 'inventory_unavailable', message: 'The inventory service did not answer.' }),
      wait: 1204,
      token: EXPIRED_TOKEN,
      post: order,
      responseHeaders: [['retry-after', '5']],
    },
    {
      at: 10300,
      method: 'POST',
      url: 'https://api.example.test/v1/orders',
      status: 401,
      statusText: 'Unauthorized',
      type: 'fetch',
      mime: 'application/json',
      body: json({ error: 'token_expired' }),
      wait: 46,
      token: EXPIRED_TOKEN,
      post: order,
      responseHeaders: [['www-authenticate', 'Bearer error="invalid_token", error_description="The token expired"']],
    },
    {
      at: 10390,
      method: 'POST',
      url: 'https://auth.example.test/oauth/token',
      status: 200,
      statusText: 'OK',
      type: 'fetch',
      mime: 'application/json',
      body: json({ access_token: FRESH_TOKEN, token_type: 'Bearer', expires_in: 900 }),
      wait: 164,
      post: { grant_type: 'refresh_token', refresh_token: fill(ALNUM, 48) },
    },
    {
      at: 10600,
      method: 'POST',
      url: 'https://api.example.test/v1/orders',
      status: 201,
      statusText: 'Created',
      type: 'fetch',
      mime: 'application/json',
      body: json({ id: 'ord-1042', status: 'confirmed', total: 89, currency: 'USD' }),
      wait: 312,
      token: FRESH_TOKEN,
      post: order,
      responseHeaders: [['location', '/v1/orders/ord-1042']],
    },
    {
      at: 10960,
      url: 'https://api.example.test/v1/orders/ord-1042',
      status: 200,
      statusText: 'OK',
      type: 'fetch',
      mime: 'application/json',
      body: json({ id: 'ord-1042', status: 'confirmed', items: [{ sku: 'KB-104', quantity: 1 }] }),
      wait: 97,
      token: FRESH_TOKEN,
    },
  ];

  window.NetworkPlusSample = Object.freeze({
    fileName: 'network-plus-sample.har',
    har: {
      log: {
        version: '1.2',
        creator: { name: 'Network+ Web sample', version: '1' },
        entries: requests.map(entry),
      },
    },
  });
})();
